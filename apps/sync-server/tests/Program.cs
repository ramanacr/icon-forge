using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using IconForge.SyncServer;
using Microsoft.AspNetCore.Builder;

// A dependency-free test runner: each case is a named async function; the process exits 1 when any fails.
var failures = new List<string>();
var passed = 0;
var dataRoot = Path.Combine(Path.GetTempPath(), $"iconforge-sync-test-{Guid.NewGuid():N}");
var alice = TokenTool.NewToken();
var bob = TokenTool.NewToken();
var projectId = Guid.NewGuid();

Dictionary<string, string?> Settings(string data, int sharedPerMinute = 20) => new()
{
    ["Urls"] = "http://127.0.0.1:0",
    ["Logging:LogLevel:Default"] = "Warning",
    ["Sync:DataDirectory"] = data,
    ["Sync:Tokens:0:Name"] = "alice",
    ["Sync:Tokens:0:Sha256"] = TokenTool.Hash(alice),
    ["Sync:Tokens:1:Name"] = "bob",
    ["Sync:Tokens:1:Sha256"] = TokenTool.Hash(bob),
    ["Sync:MaxProjectBytes"] = "200000",
    ["Sync:KeepRevisions"] = "2",
    ["Sync:SharedRequestsPerMinute"] = sharedPerMinute.ToString(System.Globalization.CultureInfo.InvariantCulture),
};

async Task<(WebApplication App, HttpClient Client)> Start(string data)
{
    var app = SyncServerApp.Build([], Settings(data));
    await app.StartAsync();
    var client = new HttpClient { BaseAddress = new Uri(app.Urls.First()) };
    return (app, client);
}

async Task Case(string name, Func<Task> body)
{
    try
    {
        await body();
        passed++;
        Console.WriteLine($"ok   {name}");
    }
    catch (Exception error)
    {
        failures.Add(name);
        Console.WriteLine($"FAIL {name}: {error.Message}");
    }
}

void Check(bool condition, string message)
{
    if (!condition) throw new InvalidOperationException(message);
}

void Status(HttpResponseMessage response, HttpStatusCode expected)
{
    Check(response.StatusCode == expected, $"expected {(int)expected}, got {(int)response.StatusCode}");
}

async Task Code(HttpResponseMessage response, string code)
{
    using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
    var actual = json.RootElement.GetProperty("code").GetString();
    Check(actual == code, $"expected error {code}, got {actual}");
}

byte[] Archive(Guid id, string content, bool withProject = true, string format = "iconforge-project", int padding = 0)
{
    using var memory = new MemoryStream();
    using (var zip = new ZipArchive(memory, ZipArchiveMode.Create, leaveOpen: true))
    {
        void Add(string name, string text, CompressionLevel level = CompressionLevel.Optimal)
        {
            var entry = zip.CreateEntry(name, level);
            // A fixed time: CreateEntry stamps the current time, so rebuilding an archive across a 2-second boundary changed its bytes.
            entry.LastWriteTime = new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
            using var writer = new StreamWriter(entry.Open(), new UTF8Encoding(false));
            writer.Write(text);
        }
        Add("manifest.json", $$"""{"contentSha256":"0","format":"{{format}}","formatVersion":1,"projectId":"{{id}}","schemaVersion":"1.1"}""");
        if (withProject) Add("project.json", $$"""{"id":"{{id}}","name":"{{content}}"}""");
        if (padding > 0) Add("extensions/test/padding.bin", Convert.ToBase64String(RandomNumberGenerator.GetBytes(padding)), CompressionLevel.NoCompression);
    }
    return memory.ToArray();
}

string Sha(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

HttpRequestMessage Request(HttpMethod method, string path, string? token = null, byte[]? body = null, string? ifMatch = null, bool create = false)
{
    var request = new HttpRequestMessage(method, path);
    if (token is not null) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
    if (body is not null) request.Content = new ByteArrayContent(body);
    if (ifMatch is not null) request.Headers.TryAddWithoutValidation("If-Match", ifMatch);
    if (create) request.Headers.TryAddWithoutValidation("If-None-Match", "*");
    return request;
}

var path = $"/api/v1/projects/{projectId}";

await Case("hash-token prints a token and its hash, and hashes standard input", async () =>
{
    var output = new StringWriter();
    Check(TokenTool.Run(["--new"], new StringReader(""), output, new StringWriter()) == 0, "--new failed");
    var lines = output.ToString().Split('\n', StringSplitOptions.RemoveEmptyEntries);
    var token = lines[0]["token:".Length..].Trim();
    var hash = lines[1]["sha256:".Length..].Trim();
    Check(TokenTool.Hash(token) == hash, "the printed hash is not the token's");
    var hashed = new StringWriter();
    Check(TokenTool.Run([], new StringReader(token + "\n"), hashed, new StringWriter()) == 0, "hashing stdin failed");
    Check(hashed.ToString().Trim() == hash, "stdin hash differs");
    Check(TokenTool.Run([], new StringReader("short\n"), new StringWriter(), new StringWriter()) == 2, "a short token was accepted");
    await Task.CompletedTask;
});

await Case("the server refuses to start without tokens", async () =>
{
    var settings = Settings(dataRoot);
    settings.Remove("Sync:Tokens:0:Name"); settings.Remove("Sync:Tokens:0:Sha256");
    settings.Remove("Sync:Tokens:1:Name"); settings.Remove("Sync:Tokens:1:Sha256");
    try { SyncServerApp.Build([], settings); }
    catch (InvalidOperationException error) when (error.Message.StartsWith("sync.config.invalid", StringComparison.Ordinal)) { return; }
    await Task.CompletedTask;
    throw new InvalidOperationException("it started");
});

var (app, client) = await Start(dataRoot);
var first = Archive(projectId, "first");
string etag = "";

await Case("health answers without a token, with security headers and no Server header", async () =>
{
    using var response = await client.GetAsync("/health");
    Status(response, HttpStatusCode.OK);
    Check(response.Headers.GetValues("X-Content-Type-Options").Single() == "nosniff", "nosniff missing");
    Check(response.Headers.CacheControl?.NoStore == true, "no-store missing");
    Check(!response.Headers.Contains("Server"), "Server header sent");
});

await Case("the API needs a valid token", async () =>
{
    using var none = await client.SendAsync(Request(HttpMethod.Get, "/api/v1/projects"));
    Status(none, HttpStatusCode.Unauthorized);
    Check(none.Headers.WwwAuthenticate.ToString() == "Bearer", "WWW-Authenticate missing");
    using var wrong = await client.SendAsync(Request(HttpMethod.Get, "/api/v1/projects", TokenTool.NewToken()));
    Status(wrong, HttpStatusCode.Unauthorized);
    using var shares = await client.SendAsync(Request(HttpMethod.Delete, "/api/v1/shares/0123456789abcdef"));
    Status(shares, HttpStatusCode.Unauthorized);
});

await Case("unknown and malformed ids", async () =>
{
    using var missing = await client.SendAsync(Request(HttpMethod.Get, path, alice));
    Status(missing, HttpStatusCode.NotFound);
    using var bad = await client.SendAsync(Request(HttpMethod.Get, "/api/v1/projects/not-a-uuid", alice));
    Status(bad, HttpStatusCode.BadRequest);
    await Code(bad, "sync.bad-id");
});

await Case("a write without a precondition is refused", async () =>
{
    using var response = await client.SendAsync(Request(HttpMethod.Put, path, alice, first));
    Status(response, (HttpStatusCode)428);
    await Code(response, "sync.precondition-required");
});

await Case("create, then a second create conflicts", async () =>
{
    using var created = await client.SendAsync(Request(HttpMethod.Put, path, alice, first, create: true));
    Status(created, HttpStatusCode.Created);
    etag = created.Headers.ETag!.Tag;
    Check(etag == $"\"{Sha(first)}\"", "the ETag is not the archive's SHA-256");
    var body = await created.Content.ReadFromJsonAsync<JsonElement>();
    Check(body.GetProperty("revision").GetInt64() == 1, "first revision is not 1");
    Check(body.GetProperty("updatedBy").GetString() == "alice", "updatedBy is not the token's name");
    using var again = await client.SendAsync(Request(HttpMethod.Put, path, bob, Archive(projectId, "other"), create: true));
    Status(again, HttpStatusCode.PreconditionFailed);
    Check(again.Headers.ETag?.Tag == etag, "412 does not carry the current ETag");
    await Code(again, "sync.conflict");
});

await Case("download returns the same bytes with ETag and revision; 304 and HEAD work", async () =>
{
    using var response = await client.SendAsync(Request(HttpMethod.Get, path, bob));
    Status(response, HttpStatusCode.OK);
    Check((await response.Content.ReadAsByteArrayAsync()).SequenceEqual(first), "bytes differ");
    Check(response.Headers.ETag?.Tag == etag, "ETag differs");
    Check(response.Headers.GetValues("X-IconForge-Revision").Single() == "1", "revision header wrong");
    Check(response.Content.Headers.ContentType?.MediaType == ProjectStore.ContentType, "content type wrong");
    var conditional = Request(HttpMethod.Get, path, bob);
    conditional.Headers.TryAddWithoutValidation("If-None-Match", etag);
    using var notModified = await client.SendAsync(conditional);
    Status(notModified, HttpStatusCode.NotModified);
    using var head = await client.SendAsync(Request(HttpMethod.Head, path, bob));
    Status(head, HttpStatusCode.OK);
    Check((await head.Content.ReadAsByteArrayAsync()).Length == 0, "HEAD sent a body");
    Check(head.Content.Headers.ContentLength == first.Length, "HEAD Content-Length wrong");
});

await Case("update needs the current ETag; an identical upload makes no new revision", async () =>
{
    var second = Archive(projectId, "second");
    using var stale = await client.SendAsync(Request(HttpMethod.Put, path, bob, second, $"\"{new string('0', 64)}\""));
    Status(stale, HttpStatusCode.PreconditionFailed);
    using var malformed = await client.SendAsync(Request(HttpMethod.Put, path, bob, second, "W/\"abc\""));
    Status(malformed, HttpStatusCode.BadRequest);
    using var updated = await client.SendAsync(Request(HttpMethod.Put, path, bob, second, etag));
    Status(updated, HttpStatusCode.OK);
    var body = await updated.Content.ReadFromJsonAsync<JsonElement>();
    Check(body.GetProperty("revision").GetInt64() == 2 && body.GetProperty("changed").GetBoolean(), "update did not make revision 2");
    etag = updated.Headers.ETag!.Tag;
    using var same = await client.SendAsync(Request(HttpMethod.Put, path, bob, second, etag));
    Status(same, HttpStatusCode.OK);
    var sameBody = await same.Content.ReadFromJsonAsync<JsonElement>();
    Check(sameBody.GetProperty("revision").GetInt64() == 2 && !sameBody.GetProperty("changed").GetBoolean(), "identical upload changed the revision");
});

await Case("uploads that are not this project's archive are refused", async () =>
{
    async Task Refused(byte[] body, string code)
    {
        using var response = await client.SendAsync(Request(HttpMethod.Put, path, alice, body, etag));
        Status(response, HttpStatusCode.UnprocessableEntity);
        await Code(response, code);
    }
    await Refused(Encoding.UTF8.GetBytes("not a zip at all"), "sync.invalid-archive");
    await Refused(Archive(projectId, "x", withProject: false), "sync.invalid-archive");
    await Refused(Archive(projectId, "x", format: "something-else"), "sync.invalid-archive");
    await Refused(Archive(Guid.NewGuid(), "x"), "sync.project-mismatch");
    using var tooLarge = await client.SendAsync(Request(HttpMethod.Put, path, alice, Archive(projectId, "big", padding: 300_000), etag));
    Status(tooLarge, HttpStatusCode.RequestEntityTooLarge);
    await Code(tooLarge, "sync.too-large");
    Check(Directory.GetFiles(Path.Combine(dataRoot, "tmp")).Length == 0, "refused uploads left temporary files");
});

await Case("only the configured number of earlier revisions is kept", async () =>
{
    foreach (var label in new[] { "third", "fourth" })
    {
        using var response = await client.SendAsync(Request(HttpMethod.Put, path, alice, Archive(projectId, label), etag));
        Status(response, HttpStatusCode.OK);
        etag = response.Headers.ETag!.Tag;
    }
    var list = await (await client.SendAsync(Request(HttpMethod.Get, $"{path}/revisions", alice))).Content.ReadFromJsonAsync<JsonElement>();
    var revisions = list.EnumerateArray().Select(entry => entry.GetProperty("revision").GetInt64()).ToArray();
    Check(revisions.SequenceEqual(new long[] { 4, 3, 2 }), $"kept revisions are {string.Join(",", revisions)}");
    Check(list[0].GetProperty("current").GetBoolean(), "the first entry is not marked current");
    using var two = await client.SendAsync(Request(HttpMethod.Get, $"{path}/revisions/2", alice));
    Status(two, HttpStatusCode.OK);
    Check((await two.Content.ReadAsByteArrayAsync()).SequenceEqual(Archive(projectId, "second")), "revision 2 bytes differ");
    using var one = await client.SendAsync(Request(HttpMethod.Get, $"{path}/revisions/1", alice));
    Status(one, HttpStatusCode.NotFound);
    Check(Directory.GetFiles(Path.Combine(dataRoot, "projects", projectId.ToString("D"), "content")).Length == 3, "pruned archives are still on disk");
});

await Case("two writers with the same ETag: exactly one wins", async () =>
{
    var a = client.SendAsync(Request(HttpMethod.Put, path, alice, Archive(projectId, "race-a"), etag));
    var b = client.SendAsync(Request(HttpMethod.Put, path, bob, Archive(projectId, "race-b"), etag));
    var results = await Task.WhenAll(a, b);
    var codes = results.Select(response => (int)response.StatusCode).OrderBy(code => code).ToArray();
    Check(codes.SequenceEqual(new[] { 200, 412 }), $"statuses were {string.Join(",", codes)}");
    etag = results.Single(response => response.StatusCode == HttpStatusCode.OK).Headers.ETag!.Tag;
    foreach (var response in results) response.Dispose();
});

await Case("the project list shows the current revision", async () =>
{
    var list = await (await client.SendAsync(Request(HttpMethod.Get, "/api/v1/projects", alice))).Content.ReadFromJsonAsync<JsonElement>();
    var entry = list.EnumerateArray().Single();
    Check(entry.GetProperty("id").GetGuid() == projectId, "wrong id");
    Check($"\"{entry.GetProperty("sha256").GetString()}\"" == etag, "listed SHA-256 is not current");
    Check(entry.GetProperty("revision").GetInt64() == 5, "listed revision is not 5");
});

string shareToken = "", shareId = "";
await Case("a share link serves the current revision without a token, as a download", async () =>
{
    using var created = await client.SendAsync(Request(HttpMethod.Post, $"{path}/shares", alice));
    Status(created, HttpStatusCode.Created);
    var body = await created.Content.ReadFromJsonAsync<JsonElement>();
    shareToken = body.GetProperty("token").GetString()!;
    shareId = body.GetProperty("id").GetString()!;
    Check(body.GetProperty("path").GetString() == $"/api/v1/shared/{shareToken}", "share path wrong");
    using var shared = await client.GetAsync($"/api/v1/shared/{shareToken}");
    Status(shared, HttpStatusCode.OK);
    Check(shared.Content.Headers.ContentDisposition?.DispositionType == "attachment", "not sent as an attachment");
    Check(Sha(await shared.Content.ReadAsByteArrayAsync()) == etag.Trim('"'), "shared bytes are not current");
    var list = await (await client.SendAsync(Request(HttpMethod.Get, $"{path}/shares", bob))).Content.ReadFromJsonAsync<JsonElement>();
    var listed = list.EnumerateArray().Single();
    Check(listed.GetProperty("id").GetString() == shareId, "share not listed");
    Check(!listed.TryGetProperty("token", out _), "the share list exposes the token");
    Check(!Directory.EnumerateFiles(dataRoot, "*", SearchOption.AllDirectories).Any(file => File.ReadAllText(file).Contains(shareToken, StringComparison.Ordinal)),
        "the share token is stored on disk");
    using var wrong = await client.GetAsync($"/api/v1/shared/{TokenTool.NewToken()}");
    Status(wrong, HttpStatusCode.NotFound);
});

await Case("revoking a share link stops it", async () =>
{
    using var revoked = await client.SendAsync(Request(HttpMethod.Delete, $"/api/v1/shares/{shareId}", bob));
    Status(revoked, HttpStatusCode.NoContent);
    using var shared = await client.GetAsync($"/api/v1/shared/{shareToken}");
    Status(shared, HttpStatusCode.NotFound);
    using var again = await client.SendAsync(Request(HttpMethod.Delete, $"/api/v1/shares/{shareId}", bob));
    Status(again, HttpStatusCode.NotFound);
});

await Case("the share endpoint is rate limited per client", async () =>
{
    var limited = false;
    for (var i = 0; i < 25 && !limited; i++)
    {
        using var response = await client.GetAsync($"/api/v1/shared/{TokenTool.NewToken()}");
        limited = response.StatusCode == HttpStatusCode.TooManyRequests;
    }
    Check(limited, "25 requests were never limited");
});

await Case("projects survive a restart", async () =>
{
    await app.StopAsync();
    await app.DisposeAsync();
    client.Dispose();
    (app, client) = await Start(dataRoot);
    using var response = await client.SendAsync(Request(HttpMethod.Get, path, alice));
    Status(response, HttpStatusCode.OK);
    Check(response.Headers.ETag?.Tag == etag, "ETag changed across a restart");
});

await Case("delete needs the current ETag and removes the project and its share links", async () =>
{
    using var shareResponse = await client.SendAsync(Request(HttpMethod.Post, $"{path}/shares", alice));
    var token = (await shareResponse.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("token").GetString()!;
    using var noPrecondition = await client.SendAsync(Request(HttpMethod.Delete, path, alice));
    Status(noPrecondition, (HttpStatusCode)428);
    using var stale = await client.SendAsync(Request(HttpMethod.Delete, path, alice, ifMatch: $"\"{new string('1', 64)}\""));
    Status(stale, HttpStatusCode.PreconditionFailed);
    using var deleted = await client.SendAsync(Request(HttpMethod.Delete, path, alice, ifMatch: etag));
    Status(deleted, HttpStatusCode.NoContent);
    using var gone = await client.SendAsync(Request(HttpMethod.Get, path, alice));
    Status(gone, HttpStatusCode.NotFound);
    Check(!Directory.Exists(Path.Combine(dataRoot, "projects", projectId.ToString("D"))), "project directory left behind");
    Check(Directory.GetFiles(Path.Combine(dataRoot, "shares")).Length == 0, "share links left behind");
    using var shared = await client.GetAsync($"/api/v1/shared/{token}");
    Check(shared.StatusCode is HttpStatusCode.NotFound or HttpStatusCode.TooManyRequests, "a deleted project's link still works");
});

await app.StopAsync();
await app.DisposeAsync();
client.Dispose();
try { Directory.Delete(dataRoot, recursive: true); } catch (IOException) { }

Console.WriteLine($"{passed} passed, {failures.Count} failed");
return failures.Count == 0 ? 0 : 1;
