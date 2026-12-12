using IconForge.SyncServer;

if (args is ["hash-token", ..])
{
    return TokenTool.Run(args[1..], Console.In, Console.Out, Console.Error);
}

try
{
    await SyncServerApp.Build(args).RunAsync();
    return 0;
}
catch (InvalidOperationException error) when (error.Message.StartsWith("sync.config.invalid", StringComparison.Ordinal))
{
    await Console.Error.WriteLineAsync(error.Message);
    return 2;
}
