using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

/**
 * Double-click entry for the portable package: no console, an Edge app-mode
 * window and a tray icon. Exactly one server may run for this directory.
 */
internal static class Program
{
    private const string Title = "个人任务工作台";
    private const string ReadyPrefix = "WORKBENCH_READY ";
    private const int WaitMs = 30000;
    private const int PollMs = 150;
    private const int ProceedNormalPath = 2;
    private const string UnresponsiveMessage = "已有实例在运行但未响应，请从托盘退出后重试";
    private const string CannotConfirmMessage = "无法确认是否已有实例在运行。为避免同时运行两份、损坏数据，本次未启动也未删除任何文件。请先确认程序状态：若程序其实正在运行，请用托盘「退出」或「退出.bat」正常停止后再重试；只有确认没有任何进程在运行时，才手动删除 runtime.pid。";

    private static string appDir;
    private static string nodeExe;
    private static string pidFile;
    private static string urlFile;
    private static string logFile;
    private static string mutexName;
    private static bool noWindow;
    private static Process node;
    private static bool nodeStarted;
    private static NotifyIcon tray;
    private static Icon trayIcon;
    private static ApplicationContext context;
    private static volatile string readyUrl;
    private static bool exiting;
    private static readonly object logLock = new object();

    [STAThread]
    private static int Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        InitializePaths();
        noWindow = Environment.GetEnvironmentVariable("WORKBENCH_NO_WINDOW") == "1";
        Directory.CreateDirectory(Path.GetDirectoryName(logFile));
        mutexName = MutexName(appDir);

        // createdNew reports object CREATION, not ownership: while any other
        // launcher holds a handle, it is false even for an unowned mutex.
        // Open without ownership and acquire explicitly to avoid the
        // release-and-restart spin between two or more waiters.
        Mutex gate;
        try
        {
            gate = new Mutex(false, mutexName);
        }
        catch (Exception error)
        {
            AppendLog("launcher", "single-instance mutex failed: " + error.Message);
            Fail("无法创建单实例锁：" + error.Message);
            return 1;
        }
        try
        {
            if (!TryAcquire(gate))
            {
                int result = WaitForOtherLauncher(gate);
                // ProceedNormalPath means the waiter acquired and KEPT ownership.
                if (result != ProceedNormalPath) return result;
            }
            try
            {
                return Run();
            }
            finally
            {
                try { gate.ReleaseMutex(); } catch { /* already released */ }
            }
        }
        finally
        {
            gate.Dispose();
        }
    }

    /** A zero-timeout acquisition; an abandoned mutex is already ours. */
    private static bool TryAcquire(Mutex gate)
    {
        try
        {
            return gate.WaitOne(0);
        }
        catch (AbandonedMutexException)
        {
            return true;
        }
        catch (Exception error)
        {
            AppendLog("launcher", "mutex wait failed: " + error.Message);
            return false;
        }
    }

    /** Keep a drive root (E:\) rooted: "E:" would be a drive-relative path. */
    private static void InitializePaths()
    {
        string full = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory);
        string root = Path.GetPathRoot(full);
        char[] separators = new char[] { Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar };
        string trimmed = full.TrimEnd(separators);
        appDir = string.Equals(trimmed, root.TrimEnd(separators), StringComparison.OrdinalIgnoreCase)
            ? full : trimmed;
        Directory.SetCurrentDirectory(appDir);
        nodeExe = Path.Combine(appDir, "node.exe");
        pidFile = Path.Combine(appDir, "runtime.pid");
        urlFile = Path.Combine(appDir, "runtime.url");
        logFile = Path.Combine(appDir, "logs", "server.log");
    }

    /**
     * The mutex holder is cold-starting. ONE deadline covers the whole wait
     * (never reset). Success requires BOTH a verified pid (this directory's
     * node.exe) and a healthy runtime.url; a stale URL of a foreign local
     * service is never proof of our instance.
     */
    private static int WaitForOtherLauncher(Mutex gate)
    {
        DateTime deadline = DateTime.UtcNow.AddMilliseconds(WaitMs);
        while (DateTime.UtcNow < deadline)
        {
            int pid;
            string candidate = ReadUrl();
            if (TryReadPid(out pid) && IsOurNode(pid) && candidate != null && IsHealthy(candidate))
            {
                OpenWindow(candidate, true);
                return 0;
            }
            // Only a process that now OWNS the mutex may take the normal path.
            // Keep ownership: releasing and restarting Main() would spin.
            if (TryAcquire(gate)) return ProceedNormalPath;
            Thread.Sleep(PollMs);
        }
        Fail(UnresponsiveMessage);
        return 1;
    }

    private static int Run()
    {
        // Existing-instance detection comes before ANY start action. Only a live
        // process whose MainModule is THIS directory's node.exe counts.
        int existingPid = 0;
        bool ours = File.Exists(pidFile) && TryReadPid(out existingPid) && IsOurNode(existingPid);
        if (ours)
        {
            DateTime deadline = DateTime.UtcNow.AddMilliseconds(WaitMs);
            bool processGone = false;
            while (DateTime.UtcNow < deadline)
            {
                string candidate = ReadUrl();
                if (candidate != null && IsHealthy(candidate))
                {
                    OpenWindow(candidate, true);
                    return 0;
                }
                if (!IsOurNode(existingPid))
                {
                    processGone = true;
                    break;
                }
                Thread.Sleep(PollMs);
            }
            if (!processGone)
            {
                if (IsOurNode(existingPid))
                {
                    // Never start a second server while a live instance is unresponsive.
                    Fail(UnresponsiveMessage);
                    return 1;
                }
                processGone = true;
            }
            // The verified process died during the wait: its files are stale.
        }
        else if (File.Exists(pidFile))
        {
            // Unclassifiable pid (garbage, unreadable module, foreign process):
            // a healthy runtime.url means we cannot safely delete or start.
            string candidate = ReadUrl();
            if (candidate != null && IsHealthy(candidate))
            {
                Fail(CannotConfirmMessage);
                return 1;
            }
        }
        DeleteRuntimeFiles();

        if (!StartNode()) return 1;
        // Every failure after the child starts must clean up THAT child and the
        // runtime files naming it, including unexpected exceptions in setup.
        try
        {
            return RunAfterStart();
        }
        catch (Exception error)
        {
            FailureCleanup();
            AppendLog("launcher", "unexpected failure after node start: " + error);
            Fail("启动器异常：" + error.Message);
            return 1;
        }
    }

    private static int RunAfterStart()
    {
        // The ready line is printed BEFORE runtime.url is written; the files are
        // only a fallback source for the URL.
        string url = null;
        DateTime readyDeadline = DateTime.UtcNow.AddMilliseconds(WaitMs);
        while (DateTime.UtcNow < readyDeadline)
        {
            string candidate = readyUrl ?? ReadUrl();
            if (candidate != null)
            {
                url = candidate;
                break;
            }
            if (node.HasExited)
            {
                Fail("服务端启动失败：\r\n\r\n" + LogTail(20));
                FailureCleanup();
                return 1;
            }
            Thread.Sleep(PollMs);
        }
        if (url == null)
        {
            Fail("服务端在 30 秒内没有就绪：\r\n\r\n" + LogTail(20));
            FailureCleanup();
            return 1;
        }
        AppendLog("launcher", "ready " + url);
        if (!WaitForHealth(url))
        {
            Fail("服务端未通过健康检查：\r\n\r\n" + LogTail(20));
            FailureCleanup();
            return 1;
        }
        // Cold start: never de-duplicate, so a stale app window from a dead
        // instance can never be foregrounded instead of opening a new one.
        OpenWindow(url, false);

        context = new ApplicationContext();
        trayIcon = MakeTrayIcon();
        ContextMenuStrip menu = new ContextMenuStrip();
        ToolStripMenuItem openItem = new ToolStripMenuItem("打开窗口");
        openItem.Click += delegate(object sender, EventArgs e) { OpenWindow(url, true); };
        ToolStripMenuItem quitItem = new ToolStripMenuItem("退出");
        quitItem.Click += delegate(object sender, EventArgs e) { Quit(); };
        menu.Items.Add(openItem);
        menu.Items.Add(quitItem);
        tray = new NotifyIcon();
        tray.Icon = trayIcon;
        tray.Text = Title;
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += delegate(object sender, EventArgs e) { OpenWindow(url, true); };
        tray.Visible = true;

        // node.exe exiting for ANY reason (crash, 退出.bat, task manager) ends us.
        System.Windows.Forms.Timer watch = new System.Windows.Forms.Timer();
        watch.Interval = 500;
        watch.Tick += delegate(object sender, EventArgs e)
        {
            if (node.HasExited)
            {
                watch.Stop();
                ShutdownAfterNodeExit();
            }
        };
        watch.Start();
        Application.Run(context);
        watch.Dispose();
        DisposeTray();
        return 0;
    }

    private static bool StartNode()
    {
        ProcessStartInfo start = new ProcessStartInfo();
        start.FileName = nodeExe;
        start.Arguments = "\"app\\server.mjs\"";
        start.WorkingDirectory = appDir;
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardOutput = true;
        start.RedirectStandardError = true;
        start.StandardOutputEncoding = new UTF8Encoding(false);
        start.StandardErrorEncoding = new UTF8Encoding(false);

        // A caller's shell must never steer the portable server (notably
        // WORKBENCH_DB_PATH, which could point at the repository database).
        StringDictionary childEnv = start.EnvironmentVariables;
        List<string> inherited = new List<string>();
        foreach (string key in childEnv.Keys)
        {
            if (key.StartsWith("WORKBENCH_", StringComparison.OrdinalIgnoreCase)) inherited.Add(key);
        }
        foreach (string key in inherited) childEnv.Remove(key);
        childEnv["WORKBENCH_PORTABLE"] = "1";
        string port = Environment.GetEnvironmentVariable("WORKBENCH_PORT");
        childEnv["WORKBENCH_PORT"] = string.IsNullOrEmpty(port) ? "3210" : port;
        childEnv["WORKBENCH_WEB_ROOT"] = "app/web";

        node = new Process();
        node.StartInfo = start;
        node.OutputDataReceived += OnStdout;
        node.ErrorDataReceived += OnStderr;
        AppendLog("launcher", "starting " + nodeExe + " \"app\\server.mjs\"");
        bool started = false;
        try
        {
            node.Start();
            started = true;
            nodeStarted = true;
            node.BeginOutputReadLine();
            node.BeginErrorReadLine();
            return true;
        }
        catch (Exception error)
        {
            // BeginOutputReadLine/BeginErrorReadLine may throw after Start().
            // Clean up before reporting: a message box must not orphan the node.
            if (started) FailureCleanup();
            AppendLog("launcher", "cannot start node.exe: " + error.Message);
            Fail("无法启动服务端：" + error.Message + "\r\n\r\n" + LogTail(20));
            return false;
        }
    }

    private sealed class ReadyLine
    {
        public string url { get; set; }
        public int pid { get; set; }
    }

    private static void OnStdout(object sender, DataReceivedEventArgs e)
    {
        if (e.Data == null) return;
        AppendLog("stdout", e.Data);
        if (!e.Data.StartsWith(ReadyPrefix, StringComparison.Ordinal)) return;
        try
        {
            ReadyLine info = new JavaScriptSerializer().Deserialize<ReadyLine>(
                e.Data.Substring(ReadyPrefix.Length));
            if (info == null || !Regex.IsMatch(info.url ?? "", "^http://127\\.0\\.0\\.1:[0-9]+$")) return;
            if (info.pid != (nodeStarted ? node.Id : 0))
            {
                AppendLog("launcher", "ignored ready line from a different pid: " + info.pid);
                return;
            }
            readyUrl = info.url;
        }
        catch (Exception error)
        {
            AppendLog("launcher", "invalid ready line: " + error.Message);
        }
    }

    private static void OnStderr(object sender, DataReceivedEventArgs e)
    {
        if (e.Data != null) AppendLog("stderr", e.Data);
    }

    private static void Quit()
    {
        if (exiting) return;
        exiting = true;
        AppendLog("launcher", "tray quit");
        KillNode();
        FailureCleanupFiles();
        DisposeTray();
        context.ExitThread();
    }

    private static void ShutdownAfterNodeExit()
    {
        if (exiting) return;
        exiting = true;
        AppendLog("launcher", "node.exe exited; launcher closing");
        FailureCleanupFiles();
        DisposeTray();
        context.ExitThread();
    }

    /** End the child we started and remove ONLY the runtime files naming it. */
    private static void FailureCleanup()
    {
        KillNode();
        FailureCleanupFiles();
    }

    private static void FailureCleanupFiles()
    {
        if (nodeStarted) DeleteRuntimeFilesFor(node.Id);
    }

    private static void KillNode()
    {
        if (!nodeStarted) return;
        try
        {
            if (!node.HasExited)
            {
                node.Kill();
                node.WaitForExit(3000);
            }
        }
        catch (Exception error)
        {
            AppendLog("launcher", "cannot stop node.exe: " + error.Message);
        }
    }

    private static void DisposeTray()
    {
        if (tray != null)
        {
            tray.Visible = false;
            tray.Dispose();
            tray = null;
        }
        if (trayIcon != null)
        {
            trayIcon.Dispose();
            trayIcon = null;
        }
    }

    private static void Fail(string message)
    {
        AppendLog("launcher", "ERROR: " + message);
        // WORKBENCH_NO_WINDOW=1 is the automation hook: keep it modal-free so a
        // broken build fails the smoke instead of hanging it.
        if (!noWindow)
        {
            MessageBox.Show(message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private static bool WaitForHealth(string candidate)
    {
        DateTime deadline = DateTime.UtcNow.AddMilliseconds(WaitMs);
        while (DateTime.UtcNow < deadline)
        {
            if (IsHealthy(candidate)) return true;
            if (node.HasExited) return false;
            Thread.Sleep(PollMs);
        }
        return false;
    }

    private static bool IsHealthy(string candidate)
    {
        try
        {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(candidate.TrimEnd('/') + "/api/health");
            request.Method = "GET";
            request.Timeout = 1500;
            request.ReadWriteTimeout = 1500;
            request.Proxy = null;
            request.KeepAlive = false;
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            {
                if (response.StatusCode != HttpStatusCode.OK) return false;
                using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    return reader.ReadToEnd().Contains("\"status\":\"ok\"");
                }
            }
        }
        catch
        {
            return false;
        }
    }

    private static bool IsOurNode(int pid)
    {
        // A pid reused by another program (or an unreadable module) is NOT ours.
        try
        {
            using (Process candidate = Process.GetProcessById(pid))
            {
                return string.Equals(candidate.MainModule.FileName, nodeExe,
                    StringComparison.OrdinalIgnoreCase);
            }
        }
        catch
        {
            return false;
        }
    }

    private static bool TryReadPid(out int pid)
    {
        pid = 0;
        try
        {
            string text = File.ReadAllText(pidFile).Trim();
            return int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out pid) && pid > 0;
        }
        catch
        {
            return false;
        }
    }

    private static string ReadUrl()
    {
        try
        {
            string candidate = File.ReadAllText(urlFile).Trim();
            return Regex.IsMatch(candidate, "^http://127\\.0\\.0\\.1:[0-9]+$") ? candidate : null;
        }
        catch
        {
            return null;
        }
    }

    private static void DeleteRuntimeFiles()
    {
        try { File.Delete(pidFile); } catch { /* best effort */ }
        try { File.Delete(urlFile); } catch { /* best effort */ }
    }

    /** Only delete files that still name OUR node process. */
    private static void DeleteRuntimeFilesFor(int pid)
    {
        int recorded;
        if (!TryReadPid(out recorded) || recorded != pid) return;
        DeleteRuntimeFiles();
    }

    private static void AppendLog(string source, string line)
    {
        lock (logLock)
        {
            try
            {
                File.AppendAllText(logFile,
                    DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture)
                        + " [" + source + "] " + line + Environment.NewLine,
                    new UTF8Encoding(false));
            }
            catch
            {
                // Logging must never break the launcher.
            }
        }
    }

    private static string LogTail(int count)
    {
        try
        {
            string[] lines = File.ReadAllLines(logFile, new UTF8Encoding(false));
            int start = Math.Max(0, lines.Length - count);
            StringBuilder tail = new StringBuilder();
            for (int i = start; i < lines.Length; i++) tail.AppendLine(lines[i]);
            return tail.ToString();
        }
        catch
        {
            return "(日志不可读)";
        }
    }

    private static string MutexName(string directory)
    {
        using (SHA256 sha = SHA256.Create())
        {
            byte[] hash = sha.ComputeHash(
                Encoding.UTF8.GetBytes(Path.GetFullPath(directory).ToLowerInvariant()));
            StringBuilder hex = new StringBuilder();
            for (int i = 0; i < 8; i++) hex.Append(hash[i].ToString("x2", CultureInfo.InvariantCulture));
            return @"Local\WorkbenchPortable_" + hex;
        }
    }

    // ---- app window -------------------------------------------------------

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hWnd, int command);
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr hIcon);

    /**
     * allowExisting = false on a cold start: always open a new app window.
     * allowExisting = true on the already-running path: foreground an EXACT
     * title match (an app-mode window), otherwise open a new app window.
     */
    private static void OpenWindow(string candidate, bool allowExisting)
    {
        if (noWindow || string.IsNullOrEmpty(candidate)) return;
        if (allowExisting && ForegroundExistingWindow()) return;
        string edge = FindEdge();
        if (edge != null)
        {
            try
            {
                ProcessStartInfo start = new ProcessStartInfo(edge,
                    "--app=" + candidate + " --window-size=1440,900");
                start.UseShellExecute = true;
                start.WorkingDirectory = Path.GetDirectoryName(edge);
                Process.Start(start);
                AppendLog("launcher", "opened app window " + candidate);
                return;
            }
            catch (Exception error)
            {
                AppendLog("launcher", "Edge app window failed: " + error.Message);
            }
        }
        try
        {
            ProcessStartInfo start = new ProcessStartInfo(candidate);
            start.UseShellExecute = true;
            Process.Start(start);
            AppendLog("launcher", "opened default browser " + candidate);
        }
        catch (Exception error)
        {
            Fail("无法打开窗口：" + error.Message);
        }
    }

    /** App-mode windows carry the page title EXACTLY; browser tabs have a suffix. */
    private static bool ForegroundExistingWindow()
    {
        IntPtr found = IntPtr.Zero;
        EnumWindowsProc callback = delegate(IntPtr hWnd, IntPtr lParam)
        {
            if (!IsWindowVisible(hWnd)) return true;
            StringBuilder text = new StringBuilder(512);
            GetWindowText(hWnd, text, text.Capacity);
            if (!string.Equals(text.ToString().Trim(), Title, StringComparison.Ordinal)) return true;
            found = hWnd;
            return false;
        };
        EnumWindows(callback, IntPtr.Zero);
        if (found == IntPtr.Zero) return false;
        ShowWindow(found, 9 /* SW_RESTORE */);
        SetForegroundWindow(found);
        return true;
    }

    private static string FindEdge()
    {
        string fromRegistry = RegistryEdge(Registry.CurrentUser,
            @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe")
            ?? RegistryEdge(Registry.LocalMachine,
                @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe")
            ?? RegistryEdge(Registry.LocalMachine,
                @"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe");
        if (fromRegistry != null) return fromRegistry;

        string programFilesX86 = Environment.GetEnvironmentVariable("ProgramFiles(x86)");
        string programFiles = Environment.GetEnvironmentVariable("ProgramFiles");
        if (string.IsNullOrEmpty(programFiles))
        {
            programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        }
        foreach (string baseDir in new string[] { programFilesX86, programFiles })
        {
            if (string.IsNullOrEmpty(baseDir)) continue;
            string candidate = Path.Combine(baseDir, @"Microsoft\Edge\Application\msedge.exe");
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    private static string RegistryEdge(RegistryKey hive, string subkey)
    {
        try
        {
            using (RegistryKey key = hive.OpenSubKey(subkey))
            {
                if (key == null) return null;
                string candidate = key.GetValue("") as string;
                if (string.IsNullOrEmpty(candidate)) return null;
                candidate = candidate.Trim().Trim('"');
                return File.Exists(candidate) ? candidate : null;
            }
        }
        catch
        {
            return null;
        }
    }

    // ---- tray icon --------------------------------------------------------

    private static Icon MakeTrayIcon()
    {
        Bitmap bitmap = new Bitmap(32, 32);
        using (Graphics graphics = Graphics.FromImage(bitmap))
        {
            graphics.SmoothingMode = SmoothingMode.AntiAlias;
            graphics.Clear(Color.Transparent);
            Rectangle square = new Rectangle(1, 1, 30, 30);
            using (GraphicsPath path = RoundedRectangle(square, 8))
            using (SolidBrush fill = new SolidBrush(Color.FromArgb(37, 99, 235)))
            {
                graphics.FillPath(fill, path);
            }
            using (Pen pen = new Pen(Color.White, 3))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                pen.LineJoin = LineJoin.Round;
                graphics.DrawLines(pen, new Point[]
                {
                    new Point(9, 17), new Point(14, 22), new Point(24, 10)
                });
            }
        }
        IntPtr handle = bitmap.GetHicon();
        Icon icon;
        using (Icon temporary = Icon.FromHandle(handle))
        {
            icon = (Icon)temporary.Clone();
        }
        DestroyIcon(handle);
        bitmap.Dispose();
        return icon;
    }

    private static GraphicsPath RoundedRectangle(Rectangle bounds, int radius)
    {
        GraphicsPath path = new GraphicsPath();
        int diameter = radius * 2;
        path.AddArc(bounds.X, bounds.Y, diameter, diameter, 180, 90);
        path.AddArc(bounds.Right - diameter, bounds.Y, diameter, diameter, 270, 90);
        path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
        path.AddArc(bounds.X, bounds.Bottom - diameter, diameter, diameter, 90, 90);
        path.CloseFigure();
        return path;
    }
}
