using System.Collections.Concurrent;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace IconForge.SyncServer;

/// <summary>One stored revision of a project archive.</summary>
public sealed record RevisionInfo(long Revision, string Sha256, long Size, DateTimeOffset UpdatedAt, string UpdatedBy);

/// <summary>meta.json: the current revision and the earlier ones that are still kept, newest first.</summary>
public sealed record ProjectMeta(Guid Id, RevisionInfo Current, IReadOnlyList<RevisionInfo> History);

public sealed class SyncException(int status, string code, string message) : Exception(message)
{
    public int Status { get; } = status;
    public string Code { get; } = code;
    /// <summary>The current ETag, sent with 412 so a client can tell what it lost to.</summary>
    public string? CurrentETag { get; init; }
}

/// <summary>
/// Projects on disk: <c>projects/{id}/meta.json</c> plus content-addressed archives in <c>projects/{id}/content/{sha256}.iconproj</c>.
/// Every write takes the project's lock, checks its precondition against the stored SHA-256 and replaces meta.json by rename,
/// so a reader sees either the old or the new revision and never a half-written one.
/// </summary>
public sealed class ProjectStore
{
    public const string ContentType = "application/vnd.iconforge.project+zip";
    private const int MaxManifestBytes = 64 * 1024;
    private const int MaxEntries = 10_000;

    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    private readonly ConcurrentDictionary<Guid, SemaphoreSlim> locks = new();
    private readonly string projectsRoot;
    private readonly string tempRoot;
    private readonly SyncOptions options;
    private readonly TimeProvider clock;

    public ProjectStore(SyncOptions options, TimeProvider clock)
    {
        this.options = options;
        this.clock = clock;
        var root = Path.GetFullPath(options.DataDirectory);
        projectsRoot = Path.Combine(root, "projects");
        tempRoot = Path.Combine(root, "tmp");
        Directory.CreateDirectory(projectsRoot);
        Directory.CreateDirectory(tempRoot);
        foreach (var stale in Directory.EnumerateFiles(tempRoot)) TryDelete(stale);
    }

    public string TempRoot => tempRoot;

    public static string ETag(string sha256) => $"\"{sha256}\"";

    public IReadOnlyList<ProjectMeta> List()
    {
        var result = new List<ProjectMeta>();
        foreach (var directory in Directory.EnumerateDirectories(projectsRoot))
        {
            if (!Guid.TryParseExact(Path.GetFileName(directory), "D", out var id)) continue;
            var meta = TryReadMeta(id);
            if (meta is not null) result.Add(meta);
        }
        return result.OrderBy(meta => meta.Id).ToList();
    }

    public ProjectMeta? TryReadMeta(Guid id)
    {
        var path = MetaPath(id);
        try
        {
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
            return JsonSerializer.Deserialize<ProjectMeta>(stream, Json);
        }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
    }

    /// <summary>Opens a revision's bytes (the current one when <paramref name="revision"/> is null).</summary>
    public (RevisionInfo Info, Stream Content)? Open(Guid id, long? revision = null)
    {
        // A writer can prune an archive between reading meta.json and opening it; one fresh read of meta.json settles it.
        for (var attempt = 0; attempt < 2; attempt++)
        {
            var meta = TryReadMeta(id);
            if (meta is null) return null;
            var info = revision is null ? meta.Current
                : meta.Current.Revision == revision ? meta.Current
                : meta.History.FirstOrDefault(entry => entry.Revision == revision);
            if (info is null) return null;
            try
            {
                var stream = new FileStream(ContentPath(id, info.Sha256), FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete,
                    81920, FileOptions.Asynchronous | FileOptions.SequentialScan);
                return (info, stream);
            }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
        }
        return null;
    }

    /// <summary>Streams a request body to a temporary file, hashing it and enforcing the size cap.</summary>
    public async Task<StagedUpload> StageAsync(Stream body, CancellationToken cancel)
    {
        var path = Path.Combine(tempRoot, $"{Guid.NewGuid():N}.upload");
        var staged = new StagedUpload(path);
        try
        {
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            await using (var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, FileOptions.Asynchronous))
            {
                var buffer = new byte[81920];
                long total = 0;
                int read;
                while ((read = await body.ReadAsync(buffer, cancel)) > 0)
                {
                    total += read;
                    if (total > options.MaxProjectBytes)
                    {
                        throw new SyncException(StatusCodes.Status413PayloadTooLarge, "sync.too-large",
                            $"A project archive can be at most {options.MaxProjectBytes} bytes");
                    }
                    hash.AppendData(buffer, 0, read);
                    await file.WriteAsync(buffer.AsMemory(0, read), cancel);
                }
                await file.FlushAsync(cancel);
                staged.Size = total;
            }
            staged.Sha256 = Convert.ToHexString(hash.GetHashAndReset()).ToLowerInvariant();
            return staged;
        }
        catch
        {
            staged.Dispose();
            throw;
        }
    }

    /// <summary>Checks that a staged upload is an IconForge project archive for <paramref name="id"/>.</summary>
    public static void ValidateArchive(string path, Guid id)
    {
        ZipArchive zip;
        var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        try { zip = new ZipArchive(stream, ZipArchiveMode.Read, leaveOpen: false); }
        catch (InvalidDataException)
        {
            stream.Dispose();
            throw Invalid("The upload is not a zip archive");
        }
        using (zip)
        {
            if (zip.Entries.Count > MaxEntries) throw Invalid("The archive has too many entries");
            var manifestEntry = zip.GetEntry("manifest.json") ?? throw Invalid("The archive has no manifest.json");
            if (zip.GetEntry("project.json") is null) throw Invalid("The archive has no project.json");
            if (manifestEntry.Length > MaxManifestBytes) throw Invalid("manifest.json is too large");
            var bytes = new byte[MaxManifestBytes + 1];
            int length = 0;
            try
            {
                using var entry = manifestEntry.Open();
                int read;
                while (length <= MaxManifestBytes && (read = entry.Read(bytes, length, bytes.Length - length)) > 0) length += read;
            }
            catch (InvalidDataException) { throw Invalid("manifest.json cannot be read"); }
            if (length > MaxManifestBytes) throw Invalid("manifest.json is too large");
            Manifest? manifest;
            try { manifest = JsonSerializer.Deserialize<Manifest>(bytes.AsSpan(0, length), Json); }
            catch (JsonException) { throw Invalid("manifest.json is not valid JSON"); }
            if (manifest is null || manifest.Format != "iconforge-project" || manifest.FormatVersion is null or < 1)
            {
                throw Invalid("manifest.json does not describe an IconForge project");
            }
            if (!Guid.TryParse(manifest.ProjectId, out var manifestId) || manifestId != id)
            {
                throw new SyncException(StatusCodes.Status422UnprocessableEntity, "sync.project-mismatch",
                    "The archive belongs to another project than the address names");
            }
        }
    }

    /// <summary>Stores a staged upload. <paramref name="ifMatch"/> is the expected current SHA-256, or null to create.</summary>
    public async Task<(RevisionInfo Info, bool Created, bool Changed)> CommitAsync(
        Guid id, StagedUpload staged, string? ifMatch, string user, CancellationToken cancel)
    {
        var gate = locks.GetOrAdd(id, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancel);
        try
        {
            var meta = TryReadMeta(id);
            CheckPrecondition(meta, ifMatch);
            if (meta is not null && meta.Current.Sha256 == staged.Sha256) return (meta.Current, false, false);

            var directory = ProjectDirectory(id);
            Directory.CreateDirectory(Path.Combine(directory, "content"));
            var contentPath = ContentPath(id, staged.Sha256);
            if (File.Exists(contentPath)) staged.Dispose();
            else staged.MoveTo(contentPath);

            var info = new RevisionInfo((meta?.Current.Revision ?? 0) + 1, staged.Sha256, staged.Size, clock.GetUtcNow(), user);
            var history = meta is null ? [] : new[] { meta.Current }.Concat(meta.History).Take(options.KeepRevisions).ToList();
            WriteMeta(new ProjectMeta(id, info, history));
            Prune(id, info, history);
            return (info, meta is null, true);
        }
        finally { gate.Release(); }
    }

    public async Task DeleteAsync(Guid id, string ifMatch, CancellationToken cancel)
    {
        var gate = locks.GetOrAdd(id, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancel);
        try
        {
            var meta = TryReadMeta(id) ?? throw NotFound();
            CheckPrecondition(meta, ifMatch);
            // Remove meta.json first, so the project disappears for readers before its archives do.
            File.Delete(MetaPath(id));
            Directory.Delete(ProjectDirectory(id), recursive: true);
        }
        finally { gate.Release(); }
    }

    public static SyncException NotFound() => new(StatusCodes.Status404NotFound, "sync.not-found", "There is no such project on this server");

    private static void CheckPrecondition(ProjectMeta? meta, string? ifMatch)
    {
        if (ifMatch is null)
        {
            if (meta is not null)
            {
                throw new SyncException(StatusCodes.Status412PreconditionFailed, "sync.conflict", "The project already exists on the server")
                { CurrentETag = ETag(meta.Current.Sha256) };
            }
            return;
        }
        if (meta is null) throw NotFound();
        if (meta.Current.Sha256 != ifMatch)
        {
            throw new SyncException(StatusCodes.Status412PreconditionFailed, "sync.conflict", "The project changed on the server since you last synced")
            { CurrentETag = ETag(meta.Current.Sha256) };
        }
    }

    private void WriteMeta(ProjectMeta meta)
    {
        var path = MetaPath(meta.Id);
        var temp = $"{path}.{Guid.NewGuid():N}.tmp";
        using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            JsonSerializer.Serialize(stream, meta, Json);
            stream.Flush(flushToDisk: true);
        }
        File.Move(temp, path, overwrite: true);
    }

    private void Prune(Guid id, RevisionInfo current, IReadOnlyList<RevisionInfo> history)
    {
        var keep = history.Select(entry => entry.Sha256).Append(current.Sha256).ToHashSet(StringComparer.Ordinal);
        foreach (var file in Directory.EnumerateFiles(Path.Combine(ProjectDirectory(id), "content"), "*.iconproj"))
        {
            if (!keep.Contains(Path.GetFileNameWithoutExtension(file))) TryDelete(file);
        }
    }

    private string ProjectDirectory(Guid id) => Path.Combine(projectsRoot, id.ToString("D"));
    private string MetaPath(Guid id) => Path.Combine(ProjectDirectory(id), "meta.json");
    private string ContentPath(Guid id, string sha256) => Path.Combine(ProjectDirectory(id), "content", $"{sha256}.iconproj");

    private static SyncException Invalid(string message) => new(StatusCodes.Status422UnprocessableEntity, "sync.invalid-archive", message);

    internal static void TryDelete(string path)
    {
        try { File.Delete(path); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private sealed record Manifest(string? Format, int? FormatVersion, string? ProjectId);
}

/// <summary>An upload on disk that is not stored yet; disposing it deletes the file unless it was moved into the store.</summary>
public sealed class StagedUpload(string path) : IDisposable
{
    private string? path = path;
    public string Path => path ?? throw new ObjectDisposedException(nameof(StagedUpload));
    public long Size { get; internal set; }
    public string Sha256 { get; internal set; } = "";

    internal void MoveTo(string destination)
    {
        File.Move(Path, destination);
        path = null;
    }

    public void Dispose()
    {
        if (path is null) return;
        ProjectStore.TryDelete(path);
        path = null;
    }
}
