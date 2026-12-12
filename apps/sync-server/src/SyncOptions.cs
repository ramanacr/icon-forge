using System.Text.RegularExpressions;

namespace IconForge.SyncServer;

/// <summary>
/// The "Sync" configuration section (appsettings.json, or environment variables such as <c>Sync__DataDirectory</c>).
/// Tokens are configured by their SHA-256, so the configuration never holds a usable secret.
/// </summary>
public sealed partial class SyncOptions
{
    public const string Section = "Sync";
    public const long MaxAllowedProjectBytes = 256L * 1024 * 1024;

    /// <summary>Where projects and share links are kept; created when missing.</summary>
    public string DataDirectory { get; set; } = "data";

    /// <summary>Who may read and write projects. At least one is required.</summary>
    public List<TokenEntry> Tokens { get; set; } = [];

    /// <summary>Largest accepted project archive; the editor and CLI refuse archives over 64 MiB themselves.</summary>
    public long MaxProjectBytes { get; set; } = 64L * 1024 * 1024;

    /// <summary>How many earlier revisions of each project stay downloadable next to the current one.</summary>
    public int KeepRevisions { get; set; } = 10;

    /// <summary>Requests per minute per client address on the unauthenticated share endpoint.</summary>
    public int SharedRequestsPerMinute { get; set; } = 60;

    public void Validate()
    {
        if (string.IsNullOrWhiteSpace(DataDirectory)) throw Invalid("Sync:DataDirectory must be set");
        if (Tokens.Count == 0)
        {
            throw Invalid("Sync:Tokens needs at least one entry with a Name and the Sha256 of its token " +
                "(run the server with `hash-token --new` to make one)");
        }
        var names = new HashSet<string>(StringComparer.Ordinal);
        foreach (var token in Tokens)
        {
            if (!NamePattern().IsMatch(token.Name)) throw Invalid($"Sync:Tokens: '{token.Name}' is not a name of 1 to 64 letters, digits, spaces, dots, dashes or underscores");
            if (!names.Add(token.Name)) throw Invalid($"Sync:Tokens: the name '{token.Name}' is used twice");
            if (!Sha256Pattern().IsMatch(token.Sha256)) throw Invalid($"Sync:Tokens: the Sha256 of '{token.Name}' is not 64 lowercase hex digits");
        }
        if (MaxProjectBytes is < 1024 or > MaxAllowedProjectBytes) throw Invalid($"Sync:MaxProjectBytes must be between 1024 and {MaxAllowedProjectBytes}");
        if (KeepRevisions is < 0 or > 1000) throw Invalid("Sync:KeepRevisions must be between 0 and 1000");
        if (SharedRequestsPerMinute is < 1 or > 100_000) throw Invalid("Sync:SharedRequestsPerMinute must be between 1 and 100000");
    }

    private static InvalidOperationException Invalid(string message) => new($"sync.config.invalid: {message}");

    [GeneratedRegex("^[A-Za-z0-9._ -]{1,64}$")]
    private static partial Regex NamePattern();

    [GeneratedRegex("^[0-9a-f]{64}$")]
    private static partial Regex Sha256Pattern();
}

public sealed class TokenEntry
{
    public string Name { get; set; } = "";
    public string Sha256 { get; set; } = "";
}
