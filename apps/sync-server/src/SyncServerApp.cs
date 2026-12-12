using System.Text.RegularExpressions;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Net.Http.Headers;

namespace IconForge.SyncServer;

public static partial class SyncServerApp
{
    private const string UserKey = "IconForge.SyncServer.User";
    private const string SharedPolicy = "shared";

    /// <summary>Builds the server. <paramref name="overrides"/> replaces configuration values, for tests.</summary>
    public static WebApplication Build(string[] args, IReadOnlyDictionary<string, string?>? overrides = null)
    {
        var builder = WebApplication.CreateSlimBuilder(new WebApplicationOptions { Args = args, ContentRootPath = AppContext.BaseDirectory });
        if (overrides is not null) builder.Configuration.AddInMemoryCollection(overrides);

        var options = new SyncOptions();
        builder.Configuration.GetSection(SyncOptions.Section).Bind(options);
        options.Validate();

        builder.Services.AddSingleton(options);
        builder.Services.AddSingleton(TimeProvider.System);
        builder.Services.AddSingleton<ProjectStore>();
        builder.Services.AddSingleton<ShareStore>();
        builder.Services.AddSingleton<TokenAuthenticator>();
        builder.WebHost.ConfigureKestrel(kestrel =>
        {
            kestrel.AddServerHeader = false;
            kestrel.Limits.MaxRequestBodySize = options.MaxProjectBytes + 1;
        });
        builder.Services.AddRateLimiter(limiter =>
        {
            limiter.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            limiter.AddPolicy(SharedPolicy, context => RateLimitPartition.GetFixedWindowLimiter(
                context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
                _ => new FixedWindowRateLimiterOptions { PermitLimit = options.SharedRequestsPerMinute, Window = TimeSpan.FromMinutes(1), QueueLimit = 0 }));
        });

        var app = builder.Build();
        app.Use(SecurityHeaders);
        app.Use(Errors);
        app.UseRateLimiter();
        Map(app);
        return app;
    }

    private static async Task SecurityHeaders(HttpContext context, Func<Task> next)
    {
        context.Response.OnStarting(() =>
        {
            var headers = context.Response.Headers;
            headers.XContentTypeOptions = "nosniff";
            headers.CacheControl = "no-store";
            headers["Referrer-Policy"] = "no-referrer";
            headers.ContentSecurityPolicy = "default-src 'none'; frame-ancestors 'none'";
            return Task.CompletedTask;
        });
        await next();
    }

    private static async Task Errors(HttpContext context, Func<Task> next)
    {
        try { await next(); }
        catch (SyncException error) when (!context.Response.HasStarted)
        {
            if (error.CurrentETag is not null) context.Response.Headers.ETag = error.CurrentETag;
            await WriteError(context, error.Status, error.Code, error.Message);
        }
        catch (BadHttpRequestException error) when (!context.Response.HasStarted && error.StatusCode == StatusCodes.Status413PayloadTooLarge)
        {
            await WriteError(context, StatusCodes.Status413PayloadTooLarge, "sync.too-large", "The project archive is too large for this server");
        }
    }

    private static Task WriteError(HttpContext context, int status, string code, string message)
    {
        context.Response.StatusCode = status;
        // The rest of an oversized body is never read, so the connection cannot carry another request.
        if (status == StatusCodes.Status413PayloadTooLarge) context.Response.Headers.Connection = "close";
        return context.Response.WriteAsJsonAsync(new ErrorBody(code, message), ProjectStore.Json);
    }

    private static void Map(WebApplication app)
    {
        app.MapGet("/health", () => Results.Json(new { status = "ok" }, ProjectStore.Json));

        var api = app.MapGroup("/api/v1/projects").AddEndpointFilter(Authenticate);

        api.MapGet("", (ProjectStore store) => Results.Json(store.List().Select(Summary), ProjectStore.Json));

        api.MapMethods("{id}", [HttpMethods.Get, HttpMethods.Head], (string id, HttpContext context, ProjectStore store) =>
            Download(context, store, ParseId(id), null));

        api.MapPut("{id}", async (string id, HttpContext context, ProjectStore store, SyncOptions options, ILoggerFactory logs) =>
        {
            var projectId = ParseId(id);
            var ifMatch = WritePrecondition(context.Request, requireExisting: false);
            if (context.Request.ContentLength > options.MaxProjectBytes)
            {
                throw new SyncException(StatusCodes.Status413PayloadTooLarge, "sync.too-large", $"A project archive can be at most {options.MaxProjectBytes} bytes");
            }
            // Fail fast on a stale precondition before reading up to 64 MiB; the commit checks it again under the lock.
            var before = store.TryReadMeta(projectId);
            if (ifMatch is null ? before is not null : before?.Current.Sha256 != ifMatch)
            {
                if (ifMatch is not null && before is null) throw ProjectStore.NotFound();
                throw new SyncException(StatusCodes.Status412PreconditionFailed, "sync.conflict",
                    ifMatch is null ? "The project already exists on the server" : "The project changed on the server since you last synced")
                { CurrentETag = before is null ? null : ProjectStore.ETag(before.Current.Sha256) };
            }
            using var staged = await store.StageAsync(context.Request.Body, context.RequestAborted);
            ProjectStore.ValidateArchive(staged.Path, projectId);
            var user = User(context);
            var (info, created, changed) = await store.CommitAsync(projectId, staged, ifMatch, user, context.RequestAborted);
            if (changed)
            {
                LogStored(logs.CreateLogger("IconForge.SyncServer"), projectId, info.Revision, user);
            }
            context.Response.Headers.ETag = ProjectStore.ETag(info.Sha256);
            context.Response.Headers["X-IconForge-Revision"] = info.Revision.ToString(System.Globalization.CultureInfo.InvariantCulture);
            var body = new RevisionBody(projectId, info.Revision, info.Sha256, info.Size, info.UpdatedAt, info.UpdatedBy, changed);
            return created ? Results.Json(body, ProjectStore.Json, statusCode: StatusCodes.Status201Created) : Results.Json(body, ProjectStore.Json);
        });

        api.MapDelete("{id}", async (string id, HttpContext context, ProjectStore store, ShareStore shares) =>
        {
            var projectId = ParseId(id);
            var ifMatch = WritePrecondition(context.Request, requireExisting: true)!;
            await store.DeleteAsync(projectId, ifMatch, context.RequestAborted);
            shares.RevokeProject(projectId);
            return Results.NoContent();
        });

        api.MapGet("{id}/revisions", (string id, ProjectStore store) =>
        {
            var meta = store.TryReadMeta(ParseId(id)) ?? throw ProjectStore.NotFound();
            var list = meta.History.Prepend(meta.Current).Select(entry => new RevisionEntry(entry.Revision, entry.Sha256, entry.Size, entry.UpdatedAt, entry.UpdatedBy, entry == meta.Current));
            return Results.Json(list, ProjectStore.Json);
        });

        api.MapMethods("{id}/revisions/{revision:long}", [HttpMethods.Get, HttpMethods.Head], (string id, long revision, HttpContext context, ProjectStore store) =>
            Download(context, store, ParseId(id), revision));

        api.MapPost("{id}/shares", (string id, HttpContext context, ProjectStore store, ShareStore shares) =>
        {
            var projectId = ParseId(id);
            if (store.TryReadMeta(projectId) is null) throw ProjectStore.NotFound();
            var (record, token) = shares.Create(projectId, User(context));
            return Results.Json(new CreatedShare(record.Id, projectId, token, $"/api/v1/shared/{token}", record.CreatedAt, record.CreatedBy),
                ProjectStore.Json, statusCode: StatusCodes.Status201Created);
        });

        api.MapGet("{id}/shares", (string id, ProjectStore store, ShareStore shares) =>
        {
            var projectId = ParseId(id);
            if (store.TryReadMeta(projectId) is null) throw ProjectStore.NotFound();
            return Results.Json(shares.ForProject(projectId), ProjectStore.Json);
        });

        app.MapDelete("/api/v1/shares/{shareId}", (string shareId, ShareStore shares) =>
            shares.Revoke(shareId) ? Results.NoContent() : throw new SyncException(StatusCodes.Status404NotFound, "sync.not-found", "There is no such share link"))
            .AddEndpointFilter(Authenticate);

        app.MapMethods("/api/v1/shared/{token}", [HttpMethods.Get, HttpMethods.Head], (string token, HttpContext context, ProjectStore store, ShareStore shares) =>
        {
            // One answer for a wrong, revoked or orphaned link, so a link's existence cannot be probed.
            var record = shares.Resolve(token) ?? throw SharedNotFound();
            var opened = store.Open(record.ProjectId) ?? throw SharedNotFound();
            context.Response.Headers["X-IconForge-Revision"] = opened.Info.Revision.ToString(System.Globalization.CultureInfo.InvariantCulture);
            return Results.Stream(opened.Content, ProjectStore.ContentType, $"{record.ProjectId:D}.iconproj",
                opened.Info.UpdatedAt, new EntityTagHeaderValue(ProjectStore.ETag(opened.Info.Sha256)));
        }).RequireRateLimiting(SharedPolicy);
    }

    private static IResult Download(HttpContext context, ProjectStore store, Guid id, long? revision)
    {
        var opened = store.Open(id, revision) ?? throw ProjectStore.NotFound();
        context.Response.Headers["X-IconForge-Revision"] = opened.Info.Revision.ToString(System.Globalization.CultureInfo.InvariantCulture);
        return Results.Stream(opened.Content, ProjectStore.ContentType, null, opened.Info.UpdatedAt,
            new EntityTagHeaderValue(ProjectStore.ETag(opened.Info.Sha256)));
    }

    private static async ValueTask<object?> Authenticate(EndpointFilterInvocationContext invocation, EndpointFilterDelegate next)
    {
        var context = invocation.HttpContext;
        var name = context.RequestServices.GetRequiredService<TokenAuthenticator>().Authenticate(context.Request);
        if (name is null)
        {
            context.Response.Headers.WWWAuthenticate = "Bearer";
            throw new SyncException(StatusCodes.Status401Unauthorized, "sync.unauthorized", "A valid sync token is needed");
        }
        context.Items[UserKey] = name;
        return await next(invocation);
    }

    private static string User(HttpContext context) => (string)context.Items[UserKey]!;

    private static Guid ParseId(string id) =>
        Guid.TryParseExact(id, "D", out var parsed)
            ? parsed
            : throw new SyncException(StatusCodes.Status400BadRequest, "sync.bad-id", "A project id is a UUID such as 0f8fad5b-d9cb-469f-a165-70867728950e");

    /// <summary>
    /// Every write states what it expects: <c>If-None-Match: *</c> to create, <c>If-Match: "sha256"</c> to replace or delete.
    /// Returns the expected SHA-256, or null for a create.
    /// </summary>
    private static string? WritePrecondition(HttpRequest request, bool requireExisting)
    {
        var ifMatch = request.Headers.IfMatch.ToString();
        var ifNoneMatch = request.Headers.IfNoneMatch.ToString();
        if (ifMatch.Length > 0 && ifNoneMatch.Length > 0) throw BadPrecondition("Send If-Match or If-None-Match, not both");
        if (ifMatch.Length > 0)
        {
            var match = ETagPattern().Match(ifMatch.Trim());
            if (!match.Success) throw BadPrecondition("If-Match must be one strong ETag returned by this server");
            return match.Groups[1].Value;
        }
        if (!requireExisting && ifNoneMatch.Trim() == "*") return null;
        throw new SyncException(StatusCodes.Status428PreconditionRequired, "sync.precondition-required",
            requireExisting ? "Send If-Match with the ETag you last saw" : "Send If-None-Match: * to create, or If-Match with the ETag you last saw to update");
    }

    private static SyncException BadPrecondition(string message) => new(StatusCodes.Status400BadRequest, "sync.bad-precondition", message);

    private static SyncException SharedNotFound() => new(StatusCodes.Status404NotFound, "sync.not-found", "This share link does not work");

    private static ProjectSummary Summary(ProjectMeta meta) =>
        new(meta.Id, meta.Current.Revision, meta.Current.Sha256, meta.Current.Size, meta.Current.UpdatedAt, meta.Current.UpdatedBy);

    [LoggerMessage(Level = LogLevel.Information, Message = "Project {Project} is at revision {Revision} from {User}")]
    private static partial void LogStored(ILogger logger, Guid project, long revision, string user);

    [GeneratedRegex("^\"([0-9a-f]{64})\"$")]
    private static partial Regex ETagPattern();

    private sealed record ErrorBody(string Code, string Message);
    private sealed record ProjectSummary(Guid Id, long Revision, string Sha256, long Size, DateTimeOffset UpdatedAt, string UpdatedBy);
    private sealed record RevisionBody(Guid Id, long Revision, string Sha256, long Size, DateTimeOffset UpdatedAt, string UpdatedBy, bool Changed);
    private sealed record RevisionEntry(long Revision, string Sha256, long Size, DateTimeOffset UpdatedAt, string UpdatedBy, bool Current);
    private sealed record CreatedShare(string Id, Guid ProjectId, string Token, string Path, DateTimeOffset CreatedAt, string CreatedBy);
}
