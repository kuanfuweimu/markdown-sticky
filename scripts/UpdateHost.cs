using System;
using System.Diagnostics;
using System.IO;

internal static class UpdateHost
{
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;

    static void Log(string text)
    {
        try { File.AppendAllText(Path.Combine(Root, "updater.log"),
            DateTime.UtcNow.ToString("o") + " [host] " + text + Environment.NewLine); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    static int Main()
    {
        try
        {
            // 在更新目录运行，避免锁定程序文件。 / Run outside the files being replaced.
            var script = Path.Combine(Root, "apply-update.ps1");
            var plan = Path.Combine(Root, "apply-plan.json");
            if (!File.Exists(script) || !File.Exists(plan))
                throw new FileNotFoundException("缺少更新文件 / Missing update files");
            var shell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
            var start = new ProcessStartInfo(shell,
                "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" +
                script + "\" -PlanPath \"" + plan + "\"") {
                WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden, RedirectStandardError = true
            };
            Log("正在启动安装脚本 / Starting installer");
            using (var installer = Process.Start(start))
            {
                string error = installer.StandardError.ReadToEnd().Trim();
                installer.WaitForExit();
                if (installer.ExitCode != 0 || error.Length > 0)
                    Log("安装脚本退出 / Installer exited (" + installer.ExitCode + ") " + error);
                return installer.ExitCode;
            }
        }
        catch (Exception error)
        {
            Log("更新助手失败 / Update helper failed: " + error.Message);
            return 1;
        }
    }
}
