using System.Security.Cryptography;
using System.Text;

namespace IconForge.SyncServer;

/// <summary>Bearer tokens: compared by SHA-256 in constant time against every configured hash.</summary>
public sealed class TokenAuthenticator
{
    private const string Prefix = "Bearer ";
    private readonly (string Name, byte[] Hash)[] tokens;

    public TokenAuthenticator(SyncOptions options)
    {
        tokens = options.Tokens.Select(token => (token.Name, Convert.FromHexString(token.Sha256))).ToArray();
    }

    /// <summary>The name of the token the request carries, or null.</summary>
    public string? Authenticate(HttpRequest request)
    {
        var header = request.Headers.Authorization.ToString();
        if (!header.StartsWith(Prefix, StringComparison.Ordinal)) return null;
        var token = header[Prefix.Length..].Trim();
        if (token.Length is < TokenTool.MinLength or > TokenTool.MaxLength) return null;
        var hash = TokenTool.HashBytes(token);
        string? match = null;
        // Every entry is compared, so the time taken does not tell which one matched.
        foreach (var (name, expected) in tokens)
        {
            if (CryptographicOperations.FixedTimeEquals(hash, expected)) match = name;
        }
        return match;
    }
}

/// <summary>`hash-token`: makes a token, or hashes one read from standard input, for the Sync:Tokens configuration.</summary>
public static class TokenTool
{
    public const int MinLength = 16;
    public const int MaxLength = 512;

    public static byte[] HashBytes(string token) => SHA256.HashData(Encoding.UTF8.GetBytes(token));

    public static string Hash(string token) => Convert.ToHexString(HashBytes(token)).ToLowerInvariant();

    /// <summary>A random 256-bit token in URL-safe base64 without padding.</summary>
    public static string NewToken() => Base64Url(RandomNumberGenerator.GetBytes(32));

    public static string Base64Url(ReadOnlySpan<byte> bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    public static int Run(IReadOnlyList<string> args, TextReader input, TextWriter output, TextWriter error)
    {
        if (args is ["--new"])
        {
            var token = NewToken();
            output.WriteLine($"token:  {token}");
            output.WriteLine($"sha256: {Hash(token)}");
            error.WriteLine("Give the token to the person who syncs; put only the sha256 in Sync:Tokens.");
            return 0;
        }
        if (args.Count == 0)
        {
            var token = input.ReadLine()?.Trim() ?? "";
            if (token.Length is < MinLength or > MaxLength)
            {
                error.WriteLine($"A token is {MinLength} to {MaxLength} characters.");
                return 2;
            }
            output.WriteLine(Hash(token));
            return 0;
        }
        error.WriteLine("Usage: IconForge.SyncServer hash-token [--new]   (without --new, reads the token from standard input)");
        return 2;
    }
}
