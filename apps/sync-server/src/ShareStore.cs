using System.Text.Json;

namespace IconForge.SyncServer;

/// <summary>A share link as stored. The token itself is never stored: the file is named by its SHA-256.</summary>
public sealed record ShareRecord(string Id, Guid ProjectId, DateTimeOffset CreatedAt, string CreatedBy);

/// <summary>
/// Read-only share links in <c>shares/{tokenSha256}.json</c>. A link always serves the project's current revision,
/// and stops working when it is revoked or its project is deleted.
/// </summary>
public sealed class ShareStore
{
    private readonly string root;
    private readonly TimeProvider clock;

    public ShareStore(SyncOptions options, TimeProvider clock)
    {
        this.clock = clock;
        root = Path.Combine(Path.GetFullPath(options.DataDirectory), "shares");
        Directory.CreateDirectory(root);
    }

    /// <summary>Makes a link; the returned token is shown once and cannot be recovered later.</summary>
    public (ShareRecord Record, string Token) Create(Guid projectId, string user)
    {
        var token = TokenTool.NewToken();
        var hash = TokenTool.Hash(token);
        var record = new ShareRecord(hash[..16], projectId, clock.GetUtcNow(), user);
        var path = Path.Combine(root, $"{hash}.json");
        using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            JsonSerializer.Serialize(stream, record, ProjectStore.Json);
        }
        return (record, token);
    }

    public ShareRecord? Resolve(string token)
    {
        if (token.Length is < TokenTool.MinLength or > TokenTool.MaxLength) return null;
        return Read(Path.Combine(root, $"{TokenTool.Hash(token)}.json"));
    }

    public IReadOnlyList<ShareRecord> ForProject(Guid projectId) =>
        All().Where(entry => entry.Record.ProjectId == projectId).Select(entry => entry.Record).OrderBy(record => record.CreatedAt).ToList();

    public bool Revoke(string id)
    {
        if (id.Length != 16 || !id.All(Uri.IsHexDigit)) return false;
        var removed = false;
        foreach (var file in Directory.EnumerateFiles(root, $"{id.ToLowerInvariant()}*.json"))
        {
            ProjectStore.TryDelete(file);
            removed = true;
        }
        return removed;
    }

    public void RevokeProject(Guid projectId)
    {
        foreach (var (path, _) in All().Where(entry => entry.Record.ProjectId == projectId)) ProjectStore.TryDelete(path);
    }

    private IEnumerable<(string Path, ShareRecord Record)> All()
    {
        foreach (var path in Directory.EnumerateFiles(root, "*.json"))
        {
            var record = Read(path);
            if (record is not null) yield return (path, record);
        }
    }

    private static ShareRecord? Read(string path)
    {
        try
        {
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
            return JsonSerializer.Deserialize<ShareRecord>(stream, ProjectStore.Json);
        }
        catch (FileNotFoundException) { return null; }
        catch (JsonException) { return null; }
    }
}
