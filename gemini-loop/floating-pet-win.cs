// Antigravity Hakimi Native Floating Pet Host for Windows 10 / 11
// Zero external dependencies: compiles with Windows built-in .NET Framework 4.x csc.exe
// and hosts the preinstalled Microsoft Edge WebView2 Runtime in borderless per-pixel transparent
// TopMost windows with 120Hz drag/stroll, multi-monitor support & pixel-exact click-through.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace HakimiFloatingPetWin
{
    #region Win32 & COM Structs

    [StructLayout(LayoutKind.Sequential)]
    struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
        public int Width { get { return Right - Left; } }
        public int Height { get { return Bottom - Top; } }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MARGINS
    {
        public int Left;
        public int Right;
        public int Top;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MONITORINFO
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct COREWEBVIEW2_COLOR
    {
        public byte A;
        public byte R;
        public byte G;
        public byte B;
    }

    #endregion

    #region WebView2 COM Interfaces (exact vtable layouts from Microsoft WebView2.h)

    [ComImport, Guid("4e8a3389-c9d8-4bd2-b6b5-124fee6cc14d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler
    {
        [PreserveSig]
        int Invoke(int errorCode, [MarshalAs(UnmanagedType.Interface)] ICoreWebView2Environment result);
    }

    [ComImport, Guid("6c4819f3-c9b7-4260-8127-c9f5bde7f68c"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICoreWebView2CreateCoreWebView2ControllerCompletedHandler
    {
        [PreserveSig]
        int Invoke(int errorCode, [MarshalAs(UnmanagedType.Interface)] ICoreWebView2Controller result);
    }

    [ComImport, Guid("b96d755e-0319-4e92-a296-23436f46a1fc"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICoreWebView2Environment
    {
        [PreserveSig]
        int CreateCoreWebView2Controller(IntPtr parentWindow, ICoreWebView2CreateCoreWebView2ControllerCompletedHandler handler);
        [PreserveSig]
        int CreateWebResourceResponse(IntPtr content, int statusCode, [MarshalAs(UnmanagedType.LPWStr)] string reasonPhrase, [MarshalAs(UnmanagedType.LPWStr)] string headers, out IntPtr response);
        [PreserveSig]
        int get_BrowserVersionString([MarshalAs(UnmanagedType.LPWStr)] out string versionInfo);
        [PreserveSig]
        int add_NewBrowserVersionAvailable(IntPtr handler, out long token);
        [PreserveSig]
        int remove_NewBrowserVersionAvailable(long token);
    }

    [ComImport, Guid("4d00c0d1-9434-4eb6-8078-8697a560334f"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICoreWebView2Controller
    {
        [PreserveSig] int get_IsVisible([MarshalAs(UnmanagedType.Bool)] out bool isVisible);
        [PreserveSig] int put_IsVisible([MarshalAs(UnmanagedType.Bool)] bool isVisible);
        [PreserveSig] int get_Bounds(out RECT bounds);
        [PreserveSig] int put_Bounds(RECT bounds);
        [PreserveSig] int get_ZoomFactor(out double zoomFactor);
        [PreserveSig] int put_ZoomFactor(double zoomFactor);
        [PreserveSig] int add_ZoomFactorChanged(IntPtr handler, out long token);
        [PreserveSig] int remove_ZoomFactorChanged(long token);
        [PreserveSig] int SetBoundsAndZoomFactor(RECT bounds, double zoomFactor);
        [PreserveSig] int MoveFocus(int reason);
        [PreserveSig] int add_MoveFocusRequested(IntPtr handler, out long token);
        [PreserveSig] int remove_MoveFocusRequested(long token);
        [PreserveSig] int add_GotFocus(IntPtr handler, out long token);
        [PreserveSig] int remove_GotFocus(long token);
        [PreserveSig] int add_LostFocus(IntPtr handler, out long token);
        [PreserveSig] int remove_LostFocus(long token);
        [PreserveSig] int add_AcceleratorKeyPressed(IntPtr handler, out long token);
        [PreserveSig] int remove_AcceleratorKeyPressed(long token);
        [PreserveSig] int get_ParentWindow(out IntPtr parentWindow);
        [PreserveSig] int put_ParentWindow(IntPtr parentWindow);
        [PreserveSig] int NotifyParentWindowPositionChanged();
        [PreserveSig] int Close();
        [PreserveSig] int get_CoreWebView2([MarshalAs(UnmanagedType.Interface)] out ICoreWebView2 coreWebView2);
    }

    [ComImport, Guid("c979903e-d4ca-4228-92eb-47ee3fa96eab"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICoreWebView2Controller2 : ICoreWebView2Controller
    {
        [PreserveSig] new int get_IsVisible([MarshalAs(UnmanagedType.Bool)] out bool isVisible);
        [PreserveSig] new int put_IsVisible([MarshalAs(UnmanagedType.Bool)] bool isVisible);
        [PreserveSig] new int get_Bounds(out RECT bounds);
        [PreserveSig] new int put_Bounds(RECT bounds);
        [PreserveSig] new int get_ZoomFactor(out double zoomFactor);
        [PreserveSig] new int put_ZoomFactor(double zoomFactor);
        [PreserveSig] new int add_ZoomFactorChanged(IntPtr handler, out long token);
        [PreserveSig] new int remove_ZoomFactorChanged(long token);
        [PreserveSig] new int SetBoundsAndZoomFactor(RECT bounds, double zoomFactor);
        [PreserveSig] new int MoveFocus(int reason);
        [PreserveSig] new int add_MoveFocusRequested(IntPtr handler, out long token);
        [PreserveSig] new int remove_MoveFocusRequested(long token);
        [PreserveSig] new int add_GotFocus(IntPtr handler, out long token);
        [PreserveSig] new int remove_GotFocus(long token);
        [PreserveSig] new int add_LostFocus(IntPtr handler, out long token);
        [PreserveSig] new int remove_LostFocus(long token);
        [PreserveSig] new int add_AcceleratorKeyPressed(IntPtr handler, out long token);
        [PreserveSig] new int remove_AcceleratorKeyPressed(long token);
        [PreserveSig] new int get_ParentWindow(out IntPtr parentWindow);
        [PreserveSig] new int put_ParentWindow(IntPtr parentWindow);
        [PreserveSig] new int NotifyParentWindowPositionChanged();
        [PreserveSig] new int Close();
        [PreserveSig] new int get_CoreWebView2([MarshalAs(UnmanagedType.Interface)] out ICoreWebView2 coreWebView2);
        [PreserveSig] int get_DefaultBackgroundColor(out COREWEBVIEW2_COLOR value);
        [PreserveSig] int put_DefaultBackgroundColor(COREWEBVIEW2_COLOR value);
    }

    [ComImport, Guid("e562e4f0-d7fa-43ac-8d71-c05150499f00"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICoreWebView2Settings
    {
        [PreserveSig] int get_IsScriptEnabled([MarshalAs(UnmanagedType.Bool)] out bool value);
        [PreserveSig] int put_IsScriptEnabled([MarshalAs(UnmanagedType.Bool)] bool value);
        [PreserveSig] int get_IsWebMessageEnabled([MarshalAs(UnmanagedType.Bool)] out bool value);
        [PreserveSig] int put_IsWebMessageEnabled([MarshalAs(UnmanagedType.Bool)] bool value);
        [PreserveSig] int get_AreDefaultScriptDialogsEnabled([MarshalAs(UnmanagedType.Bool)] out bool value);
        [PreserveSig] int put_AreDefaultScriptDialogsEnabled([MarshalAs(UnmanagedType.Bool)] bool value);
        [PreserveSig] int get_IsStatusBarEnabled([MarshalAs(UnmanagedType.Bool)] out bool value);
        [PreserveSig] int put_IsStatusBarEnabled([MarshalAs(UnmanagedType.Bool)] bool value);
        [PreserveSig] int get_AreDevToolsEnabled([MarshalAs(UnmanagedType.Bool)] out bool value);
        [PreserveSig] int put_AreDevToolsEnabled([MarshalAs(UnmanagedType.Bool)] bool value);
        [PreserveSig] int get_AreDefaultContextMenusEnabled([MarshalAs(UnmanagedType.Bool)] out bool value);
        [PreserveSig] int put_AreDefaultContextMenusEnabled([MarshalAs(UnmanagedType.Bool)] bool value);
        [PreserveSig] int get_AreHostObjectsAllowed([MarshalAs(UnmanagedType.Bool)] out bool value);
        [PreserveSig] int put_AreHostObjectsAllowed([MarshalAs(UnmanagedType.Bool)] bool value);
        [PreserveSig] int get_IsZoomControlEnabled([MarshalAs(UnmanagedType.Bool)] out bool value);
        [PreserveSig] int put_IsZoomControlEnabled([MarshalAs(UnmanagedType.Bool)] bool value);
        [PreserveSig] int get_IsBuiltInErrorPageEnabled([MarshalAs(UnmanagedType.Bool)] out bool value);
        [PreserveSig] int put_IsBuiltInErrorPageEnabled([MarshalAs(UnmanagedType.Bool)] bool value);
    }

    [ComImport, Guid("76eceacb-0462-4d94-ac83-423a6793775e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICoreWebView2
    {
        [PreserveSig] int get_Settings([MarshalAs(UnmanagedType.Interface)] out ICoreWebView2Settings settings);
        [PreserveSig] int get_Source([MarshalAs(UnmanagedType.LPWStr)] out string uri);
        [PreserveSig] int Navigate([MarshalAs(UnmanagedType.LPWStr)] string uri);
        [PreserveSig] int NavigateToString([MarshalAs(UnmanagedType.LPWStr)] string htmlContent);
        [PreserveSig] int add_NavigationStarting(IntPtr h, out long t);
        [PreserveSig] int remove_NavigationStarting(long t);
        [PreserveSig] int add_ContentLoading(IntPtr h, out long t);
        [PreserveSig] int remove_ContentLoading(long t);
        [PreserveSig] int add_SourceChanged(IntPtr h, out long t);
        [PreserveSig] int remove_SourceChanged(long t);
        [PreserveSig] int add_HistoryChanged(IntPtr h, out long t);
        [PreserveSig] int remove_HistoryChanged(long t);
        [PreserveSig] int add_NavigationCompleted(IntPtr h, out long t);
        [PreserveSig] int remove_NavigationCompleted(long t);
        [PreserveSig] int add_FrameNavigationStarting(IntPtr h, out long t);
        [PreserveSig] int remove_FrameNavigationStarting(long t);
        [PreserveSig] int add_FrameNavigationCompleted(IntPtr h, out long t);
        [PreserveSig] int remove_FrameNavigationCompleted(long t);
        [PreserveSig] int add_ScriptDialogOpening(IntPtr h, out long t);
        [PreserveSig] int remove_ScriptDialogOpening(long t);
        [PreserveSig] int add_PermissionRequested(IntPtr h, out long t);
        [PreserveSig] int remove_PermissionRequested(long t);
        [PreserveSig] int add_ProcessFailed(IntPtr h, out long t);
        [PreserveSig] int remove_ProcessFailed(long t);
        [PreserveSig] int AddScriptToExecuteOnDocumentCreated([MarshalAs(UnmanagedType.LPWStr)] string js, IntPtr h);
        [PreserveSig] int RemoveScriptToExecuteOnDocumentCreated([MarshalAs(UnmanagedType.LPWStr)] string id);
        [PreserveSig] int ExecuteScript([MarshalAs(UnmanagedType.LPWStr)] string js, ICoreWebView2ExecuteScriptCompletedHandler h);
        [PreserveSig] int CapturePreview(int fmt, IntPtr stream, IntPtr h);
        [PreserveSig] int Reload();
        [PreserveSig] int PostWebMessageAsJson([MarshalAs(UnmanagedType.LPWStr)] string json);
        [PreserveSig] int PostWebMessageAsString([MarshalAs(UnmanagedType.LPWStr)] string str);
        [PreserveSig] int add_WebMessageReceived(ICoreWebView2WebMessageReceivedEventHandler h, out long t);
        [PreserveSig] int remove_WebMessageReceived(long t);
    }

    [ComImport, Guid("57213f19-00e6-49fa-8e07-898ea01ecbd2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICoreWebView2WebMessageReceivedEventHandler
    {
        [PreserveSig] int Invoke(ICoreWebView2 sender, ICoreWebView2WebMessageReceivedEventArgs args);
    }

    [ComImport, Guid("0f99a40c-e962-4207-9e92-e3d542eff849"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICoreWebView2WebMessageReceivedEventArgs
    {
        [PreserveSig] int get_Source([MarshalAs(UnmanagedType.LPWStr)] out string value);
        [PreserveSig] int get_WebMessageAsJson([MarshalAs(UnmanagedType.LPWStr)] out string value);
        [PreserveSig] int TryGetWebMessageAsString([MarshalAs(UnmanagedType.LPWStr)] out string value);
    }

    [ComImport, Guid("49511172-cc67-4bca-9923-137112f4c4cc"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICoreWebView2ExecuteScriptCompletedHandler
    {
        [PreserveSig] int Invoke(int errorCode, [MarshalAs(UnmanagedType.LPWStr)] string result);
    }

    #endregion

    #region Win32 P/Invoke

    static class Native
    {
        public const int GWL_EXSTYLE = -20;
        public const long WS_EX_TOPMOST = 0x00000008L;
        public const long WS_EX_TRANSPARENT = 0x00000020L;
        public const long WS_EX_TOOLWINDOW = 0x00000080L;
        public const long WS_EX_LAYERED = 0x00080000L;
        public const long WS_EX_NOACTIVATE = 0x08000000L;

        public const uint LWA_ALPHA = 0x00000002;
        public const uint SWP_NOSIZE = 0x0001;
        public const uint SWP_NOMOVE = 0x0002;
        public const uint SWP_NOZORDER = 0x0004;
        public const uint SWP_NOACTIVATE = 0x0010;
        public const uint SWP_SHOWWINDOW = 0x0040;
        public const uint SWP_HIDEWINDOW = 0x0080;

        public const int SW_HIDE = 0;
        public const int SW_SHOW = 5;
        public const int SW_SHOWNOACTIVATE = 4;
        public const int SW_RESTORE = 9;

        public const int WM_ERASEBKGND = 0x0014;
        public const int WM_MOUSEACTIVATE = 0x0021;
        public const int WM_DPICHANGED = 0x02E0;
        public const int MA_NOACTIVATE = 3;

        public const int VK_LBUTTON = 0x01;
        public const int VK_RBUTTON = 0x02;
        public const int SM_SWAPBUTTON = 23;
        public const uint MONITOR_DEFAULTTONEAREST = 2;
        public const uint GW_OWNER = 4;
        public const int DWMWA_NCRENDERING_POLICY = 2;
        public const int DWMNCRP_DISABLED = 1;
        public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
        public const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        public const int DWMWCP_DONOTROUND = 1;
        public const int DWMWA_BORDER_COLOR = 34;
        public const uint DWMWA_COLOR_NONE = 0xFFFFFFFEu;

        public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr LoadLibrary(string lpFileName);

        [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true)]
        public static extern IntPtr GetProcAddress(IntPtr hModule, string procName);

        [DllImport("dwmapi.dll")]
        public static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref MARGINS pMarInset);

        [DllImport("dwmapi.dll")]
        public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

        [DllImport("dwmapi.dll")]
        public static extern int DwmSetWindowAttribute(IntPtr hwnd, int dwAttribute, ref int pvAttribute, int cbAttribute);

        [DllImport("user32.dll")]
        public static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint crKey, byte bAlpha, uint dwFlags);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
        public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

        [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
        public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

        [DllImport("user32.dll")]
        public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        public static extern bool GetCursorPos(out POINT lpPoint);

        [DllImport("user32.dll")]
        public static extern short GetAsyncKeyState(int vKey);

        [DllImport("user32.dll")]
        public static extern int GetSystemMetrics(int nIndex);

        [DllImport("user32.dll")]
        public static extern IntPtr MonitorFromPoint(POINT pt, uint dwFlags);

        [DllImport("user32.dll")]
        public static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("shcore.dll")]
        public static extern int SetProcessDpiAwareness(int awareness);

        [DllImport("user32.dll")]
        public static extern uint GetDpiForWindow(IntPtr hwnd);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("winmm.dll")]
        public static extern uint timeBeginPeriod(uint uPeriod);

        [DllImport("winmm.dll")]
        public static extern uint timeEndPeriod(uint uPeriod);

        public static void EnablePerMonitorDpi()
        {
            try
            {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
                if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
            }
            catch { }
            try
            {
                if (SetProcessDpiAwareness(2) == 0) return;
            }
            catch { }
            try { SetProcessDPIAware(); } catch { }
        }

        public static double GetDpiScale(IntPtr hwnd)
        {
            try
            {
                if (hwnd != IntPtr.Zero)
                {
                    uint dpi = GetDpiForWindow(hwnd);
                    if (dpi >= 72 && dpi <= 480) return dpi / 96.0;
                }
            }
            catch { }
            return 1.0;
        }

        public static RECT GetWorkAreaForPoint(POINT pt)
        {
            IntPtr mon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            return GetWorkAreaForMonitor(mon);
        }

        public static RECT GetWorkAreaForWindow(IntPtr hwnd)
        {
            IntPtr mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            return GetWorkAreaForMonitor(mon);
        }

        private static RECT GetWorkAreaForMonitor(IntPtr mon)
        {
            var mi = new MONITORINFO();
            mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
            if (mon != IntPtr.Zero && GetMonitorInfo(mon, ref mi))
            {
                return mi.rcWork;
            }
            var wa = Screen.PrimaryScreen.WorkingArea;
            return new RECT { Left = wa.Left, Top = wa.Top, Right = wa.Right, Bottom = wa.Bottom };
        }
    }

    #endregion

    #region Helper Callback Wrappers

    sealed class ActionEnvHandler : ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler
    {
        private readonly Action<int, ICoreWebView2Environment> _cb;
        public ActionEnvHandler(Action<int, ICoreWebView2Environment> cb) { _cb = cb; }
        public int Invoke(int errorCode, ICoreWebView2Environment result)
        {
            if (_cb != null) _cb(errorCode, result);
            return 0;
        }
    }

    sealed class ActionCtrlHandler : ICoreWebView2CreateCoreWebView2ControllerCompletedHandler
    {
        private readonly Action<int, ICoreWebView2Controller> _cb;
        public ActionCtrlHandler(Action<int, ICoreWebView2Controller> cb) { _cb = cb; }
        public int Invoke(int errorCode, ICoreWebView2Controller result)
        {
            if (_cb != null) _cb(errorCode, result);
            return 0;
        }
    }

    sealed class ActionMsgHandler : ICoreWebView2WebMessageReceivedEventHandler
    {
        private readonly Action<string> _cb;
        public ActionMsgHandler(Action<string> cb) { _cb = cb; }
        public int Invoke(ICoreWebView2 sender, ICoreWebView2WebMessageReceivedEventArgs args)
        {
            try
            {
                string json;
                if (args != null && args.get_WebMessageAsJson(out json) == 0 && !string.IsNullOrEmpty(json))
                {
                    if (_cb != null) _cb(json);
                }
            }
            catch { }
            return 0;
        }
    }

    sealed class ActionExecHandler : ICoreWebView2ExecuteScriptCompletedHandler
    {
        private readonly Action<int, string> _cb;
        public ActionExecHandler(Action<int, string> cb) { _cb = cb; }
        public int Invoke(int errorCode, string result)
        {
            if (_cb != null) _cb(errorCode, result);
            return 0;
        }
    }

    #endregion

    #region Transparent Borderless Form

    sealed class FloatingHostForm : Form
    {
        private readonly bool _noActivate;
        public ICoreWebView2Controller Controller;
        public Action OnDpiScaleChanged;

        public FloatingHostForm(bool noActivate)
        {
            _noActivate = noActivate;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.Black;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint, true);
        }

        protected override bool ShowWithoutActivation
        {
            get { return _noActivate; }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= (int)(Native.WS_EX_TOOLWINDOW | Native.WS_EX_TOPMOST | Native.WS_EX_LAYERED);
                if (_noActivate) cp.ExStyle |= (int)Native.WS_EX_NOACTIVATE;
                return cp;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            ApplyGlassTransparency();
        }

        public void ApplyGlassTransparency()
        {
            if (!IsHandleCreated) return;
            try { Native.SetLayeredWindowAttributes(Handle, 0, 255, Native.LWA_ALPHA); } catch { }
            // Disable DWM non-client drop shadow, rounded frame shadow, and 1px Win11 border around transparent HWND
            try
            {
                int ncDisabled = Native.DWMNCRP_DISABLED;
                Native.DwmSetWindowAttribute(Handle, Native.DWMWA_NCRENDERING_POLICY, ref ncDisabled, sizeof(int));
            }
            catch { }
            try
            {
                int noRound = Native.DWMWCP_DONOTROUND;
                Native.DwmSetWindowAttribute(Handle, Native.DWMWA_WINDOW_CORNER_PREFERENCE, ref noRound, sizeof(int));
            }
            catch { }
            try
            {
                int noBorder = unchecked((int)Native.DWMWA_COLOR_NONE);
                Native.DwmSetWindowAttribute(Handle, Native.DWMWA_BORDER_COLOR, ref noBorder, sizeof(int));
            }
            catch { }
            try
            {
                var m = new MARGINS { Left = -1, Right = -1, Top = -1, Bottom = -1 };
                Native.DwmExtendFrameIntoClientArea(Handle, ref m);
            }
            catch { }
        }

        protected override void OnPaintBackground(PaintEventArgs e) { }

        protected override void OnPaint(PaintEventArgs e)
        {
            try { e.Graphics.Clear(Color.FromArgb(0, 0, 0, 0)); } catch { }
        }

        public void SyncWebViewBounds()
        {
            if (Controller == null || !IsHandleCreated) return;
            try
            {
                var r = new RECT { Left = 0, Top = 0, Right = ClientSize.Width, Bottom = ClientSize.Height };
                Controller.put_Bounds(r);
                Controller.NotifyParentWindowPositionChanged();
            }
            catch { }
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            SyncWebViewBounds();
        }

        protected override void OnLocationChanged(EventArgs e)
        {
            base.OnLocationChanged(e);
            if (Controller != null)
            {
                try { Controller.NotifyParentWindowPositionChanged(); } catch { }
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == Native.WM_ERASEBKGND)
            {
                m.Result = new IntPtr(1);
                return;
            }
            if (_noActivate && m.Msg == Native.WM_MOUSEACTIVATE)
            {
                m.Result = new IntPtr(Native.MA_NOACTIVATE);
                return;
            }
            if (m.Msg == Native.WM_DPICHANGED)
            {
                base.WndProc(ref m);
                if (OnDpiScaleChanged != null) OnDpiScaleChanged();
                return;
            }
            base.WndProc(ref m);
        }
    }

    #endregion

    #region Main Floating Pet Host Controller

    sealed class HakimiPetApp : ApplicationContext
    {
        private const double ASPECT = 1.5;
        private const int EXTRA_H = 104;
        private const int MIN_STAGE_W = 432;
        private const int PANEL_PAD_X = 28;
        private const int PANEL_PAD_T = 22;
        private const int PANEL_PAD_B = 34;
        private const int PANEL_W = 388 + PANEL_PAD_X * 2; // 444
        private const int PANEL_H = 372 + PANEL_PAD_T + PANEL_PAD_B; // 428
        private const int ORB_SIZE = 76;

        [UnmanagedFunctionPointer(CallingConvention.StdCall, CharSet = CharSet.Unicode)]
        private delegate int CreateEnvInternalDel(
            [MarshalAs(UnmanagedType.I1)] bool checkRunning,
            int runtimeType,
            [MarshalAs(UnmanagedType.LPWStr)] string userDataFolder,
            IntPtr envOptions,
            ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler handler);

        [UnmanagedFunctionPointer(CallingConvention.StdCall, CharSet = CharSet.Unicode)]
        private delegate int CreateEnvLoaderDel(
            [MarshalAs(UnmanagedType.LPWStr)] string browserExecutableFolder,
            [MarshalAs(UnmanagedType.LPWStr)] string userDataFolder,
            IntPtr envOptions,
            ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler handler);

        private readonly int _port;
        private readonly string _baseDir;
        private readonly string _logPath;
        private readonly int _companionPid;
        private readonly uint _myPid;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };

        private readonly FloatingHostForm _petWin;
        private readonly FloatingHostForm _panelWin;
        private ICoreWebView2Environment _env;
        private ICoreWebView2Controller _petCtrl;
        private ICoreWebView2 _petWv;
        private ICoreWebView2Controller _panelCtrl;
        private ICoreWebView2 _panelWv;

        // Keep delegates / COM handlers rooted for lifetime of app
        private ActionEnvHandler _envHandler;
        private ActionCtrlHandler _petCtrlHandler;
        private ActionCtrlHandler _panelCtrlHandler;
        private ActionMsgHandler _petMsgHandler;
        private ActionMsgHandler _panelMsgHandler;
        private ActionExecHandler _noopExecHandler;
        private ActionExecHandler _probeExecHandler;

        private readonly System.Windows.Forms.Timer _fastTimer;
        private readonly System.Windows.Forms.Timer _bindTimer;

        // Logical & host state (mirrors macOS floating-pet.js)
        private int _savedSizeH = 240;
        private bool _isPetVisible = true;
        private bool _petEnabledOverall = true;
        private string _petDockMode = "desktop";
        private long _lastPopOutTs = 0;
        private long _composerSnapCooldownUntil = 0;
        private double _compRelLeft = 0, _compRelTop = 0, _compRelRight = 0, _compRelBottom = 0;
        private bool _compRectValid = false;
        private bool _hasDragSnapZone = false;
        private RECT _dragSnapZone;
        private bool _dragNearComposer = false;
        private int _dragSnapRelPct = 16;
        private int _dragSnapLastSentPct = -1;
        private long _dragSnapLastSentAt = 0;
        private ToolStripMenuItem _trayDockModeItem;
        private bool _boundToAgy = false;
        private bool _isOrbMode = false;
        private bool _isPanelOpen = false;
        private bool _isShowingOnScreen = false;
        private int _savedFullX;
        private int _savedFullY;
        private int _savedOrbX;
        private int _savedOrbY;
        private bool _hasSavedOrbPos = false;
        private bool _lastAgyRunning = false;
        private bool _hasLastAgyRect = false;
        private RECT _lastAgyRect;
        private bool _dockedOnce = false;
        private bool _hasStrollSub = false;
        private double _strollSubX;
        private double _strollSubY;

        // IDE side-edge magnet: live tactile snap while dragging + edge tuck & hover peek
        private string _sideDockEdge = ""; // "" | "left" | "right"
        private bool _sideDockPeeking = false;
        private long _sideDockLastHoverMs = 0;
        private double _sideDockAnimX = 0;
        private bool _sideDockAnimActive = false;
        private long _sideDockLastTickMs = 0;
        private string _dragMagnetEdge = ""; // "" | "left" | "right"

        // Drag, stroll, wand, click-through state
        private bool _nativeDragging = false;
        private bool _dragSawNativeBtnDown = false;
        private bool _dragUipiLogged = false;
        private bool _dragArmed = false;
        private bool _dragArmSawNativeBtnDown = false;
        private long _dragArmAtMs = 0;
        private int _dragArmMouseX = 0;
        private int _dragArmMouseY = 0;
        private double _dragArmGrabX = 0;
        private double _dragArmGrabY = 0;
        private double _dragArmGrabTop = 0;
        private bool _dragArmHasGrab = false;
        private bool _dragArmHasGrabTop = false;
        private bool _nativeStrolling = false;
        private double _nativeStrollVx = 0;
        private double _nativeStrollVy = 0;
        private long _lastStrollTickMs = 0;
        private long _lastIdleHitCheckMs = 0;
        private bool _wandActive = false;
        private long _lastWandTickMs = 0;
        private double _lastWandSentX = -9999;
        private double _lastWandSentY = -9999;
        private bool _lastWandSentInside = false;
        private bool _lastWandSentNear = false;
        private bool _lastIgnoresMouse = false;
        private bool _lastPanelIgnoresMouse = false;
        private bool _wasInsideWin = false;
        private int _alphaMaskW = 0;
        private int _alphaMaskH = 0;
        private byte[] _alphaMaskBits = null;
        private bool _probeHitPending = false;
        private long _probeHitLastAt = 0;
        private long _probeHitLastSent = 0;

        private int _dragMouseStartX = 0;
        private int _dragMouseStartY = 0;
        private int _dragWinStartX = 0;
        private int _dragWinStartY = 0;
        private RECT _dragActiveWa = new RECT();
        private bool _hasDragActiveWa = false;
        private int _dragLastMX = 0;
        private int _dragLastMY = 0;
        private long _dragLastTickMs = 0;
        private double _dragVelX = 0;
        private double _dragVelY = 0;
        private long _dragLastTiltSentAt = 0;
        private bool _dragTiltZeroSent = true;
        private int _dragShakeDir = 0;
        private int _dragShakeFlips = 0;
        private long _dragShakeAt = 0;
        private bool _dragDizzySent = false;
        private long _lastEdgeNotifyAt = 0;

        private bool _landCoastActive = false;
        private double _landCoastVx = 0;
        private double _landCoastSubX = 0;
        private RECT _landCoastWa = new RECT();
        private bool _hasLandCoastWa = false;
        private long _landCoastLastMs = 0;
        private long _landCoastUntil = 0;

        private long _lastHealthCheckMs = 0;
        private int _healthFailCount = 0;
        private bool _healthProbeInFlight = false;
        private DateTime _lastPrefsWriteUtc = DateTime.MinValue;
        private NotifyIcon _trayIcon = null;
        private IntPtr _trayIconHandle = IntPtr.Zero;
        private ToolStripMenuItem _trayToggleItem = null;
        private ToolStripMenuItem _trayRelaunchThemeItem = null;
        private ToolStripMenuItem _traySplashItem = null;
        private ToolStripMenuItem _traySplashModeItem = null;
        private ToolStripMenuItem _trayPanelItem = null;
        private ToolStripMenuItem _trayDockItem = null;
        private ToolStripMenuItem _trayQuitItem = null;
        private string _lang = "zh-CN";
        private bool _bgEnabled = true;
        private bool _cdpConnected = false;
        private bool _autoAttachTheme = true;
        private string _splashMode = "full";
        private long _lastCdpProbeMs = 0;
        private bool _cdpProbeInFlight = false;
        private long _noCdpFirstSeenMs = 0;
        private IntPtr _lastNotifiedNoCdpHwnd = IntPtr.Zero;
        private long _lastRelaunchReqMs = 0;
        private bool _userQuitRequested = false;
        private bool _companionShutdown = false;
        private bool _internalDisposing = false;
        private bool _initialPopAtCursor = false;
        private bool _pendingInitialOpenPanel = false;

        public HakimiPetApp(int port, string baseDir, int companionPid)
        {
            _port = port;
            _baseDir = baseDir;
            _logPath = Path.Combine(baseDir, "floating-pet.log");
            _companionPid = companionPid;
            _myPid = (uint)Process.GetCurrentProcess().Id;

            HydrateInitialPrefs();

            _petWin = new FloatingHostForm(true);
            _panelWin = new FloatingHostForm(false);

            // Initial position at bottom-right of primary monitor work area
            var wa = Screen.PrimaryScreen.WorkingArea;
            int logW, logH;
            CalcPetLogicalDims(_savedSizeH, out logW, out logH);
            // Create handles first so GetDpiForWindow works accurately
            var unused1 = _petWin.Handle;
            var unused2 = _panelWin.Handle;
            double scale = Native.GetDpiScale(_petWin.Handle);
            int physW = ScalePx(logW, scale);
            int physH = ScalePx(logH, scale);
            if (_initialPopAtCursor)
            {
                Point ml = Cursor.Position;
                Rectangle curWa = Screen.FromPoint(ml).WorkingArea;
                _savedFullX = Math.Max(curWa.Left, Math.Min(curWa.Right - physW, ml.X - physW / 2));
                _savedFullY = Math.Max(curWa.Top, Math.Min(curWa.Bottom - physH, ml.Y - physH / 2));
            }
            else
            {
                _savedFullX = wa.Right - physW - ScalePx(8, scale);
                _savedFullY = wa.Bottom - physH - ScalePx(32, scale);
            }

            SetPetWindowPhysicalRect(_savedFullX, _savedFullY, physW, physH);
            SetPanelWindowPhysicalRect(_savedFullX, Math.Max(wa.Top + 8, _savedFullY - ScalePx(PANEL_H, scale)), ScalePx(PANEL_W, scale), ScalePx(PANEL_H, scale));

            _petWin.OnDpiScaleChanged = OnPetDpiChanged;
            _petWin.FormClosed += delegate
            {
                if (!_internalDisposing && !_companionShutdown && !_userQuitRequested)
                {
                    QuitPetFromUser();
                    return;
                }
                ExitThread();
            };

            _noopExecHandler = new ActionExecHandler(delegate { });
            _probeExecHandler = new ActionExecHandler(OnProbeHitResult);
            _petMsgHandler = new ActionMsgHandler(OnWebMessage);
            _panelMsgHandler = new ActionMsgHandler(OnWebMessage);

            _fastTimer = new System.Windows.Forms.Timer { Interval = 8 };
            _fastTimer.Tick += delegate { FastMotionTick(); };

            _bindTimer = new System.Windows.Forms.Timer { Interval = 350 };
            _bindTimer.Tick += delegate { SyncBindingTick(); };

            if (_isPetVisible) ShowPetWindowNoActivate();
            else HidePetWindow();
            HidePanelWindow();

            InitTrayIcon();
            InitWebView2();
        }

        private Icon CreateStarGemTrayIcon()
        {
            using (var bmp = new Bitmap(32, 32, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
            {
                using (var g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                    g.Clear(Color.Transparent);
                    using (var bgBrush = new SolidBrush(Color.FromArgb(235, 18, 22, 54)))
                    using (var rimPen = new Pen(Color.FromArgb(220, 166, 198, 255), 2.0f))
                    {
                        g.FillEllipse(bgBrush, 2, 2, 28, 28);
                        g.DrawEllipse(rimPen, 2, 2, 28, 28);
                    }
                    var starPts = new PointF[]
                    {
                        new PointF(16f, 5f),
                        new PointF(19.2f, 12.8f),
                        new PointF(27f, 16f),
                        new PointF(19.2f, 19.2f),
                        new PointF(16f, 27f),
                        new PointF(12.8f, 19.2f),
                        new PointF(5f, 16f),
                        new PointF(12.8f, 12.8f),
                    };
                    using (var starBrush = new SolidBrush(Color.FromArgb(255, 245, 198, 232)))
                    using (var coreBrush = new SolidBrush(Color.FromArgb(255, 253, 238, 172)))
                    {
                        g.FillPolygon(starBrush, starPts);
                        g.FillEllipse(coreBrush, 13.5f, 13.5f, 5f, 5f);
                    }
                }
                _trayIconHandle = bmp.GetHicon();
                return Icon.FromHandle(_trayIconHandle);
            }
        }

        private string PickLang(string zhCn, string zhTw, string en, string ja, string ko)
        {
            string l = (_lang ?? "zh-CN").Trim();
            if (l.StartsWith("zh-TW", StringComparison.OrdinalIgnoreCase) || l.StartsWith("zh-HK", StringComparison.OrdinalIgnoreCase)) return zhTw;
            if (l.StartsWith("en", StringComparison.OrdinalIgnoreCase)) return en;
            if (l.StartsWith("ja", StringComparison.OrdinalIgnoreCase)) return ja;
            if (l.StartsWith("ko", StringComparison.OrdinalIgnoreCase)) return ko;
            return zhCn;
        }

        private void TriggerThemedAntigravityRelaunch()
        {
            long now = NowMs();
            if (now - _lastRelaunchReqMs < 6000) return;
            _lastRelaunchReqMs = now;
            _noCdpFirstSeenMs = 0;
            Log("Requesting themed Antigravity relaunch via /api/relaunch-antigravity");
            PostCompanion("/api/relaunch-antigravity", "{}");
        }

        private void UpdateTrayMenuText()
        {
            try
            {
                if (_trayToggleItem != null)
                {
                    _trayToggleItem.Text = _petEnabledOverall
                        ? PickLang("隐藏哈基米桌宠", "隱藏哈基米桌寵", "Hide Hakimi Pet", "ハキミを隠す", "하키미 펫 숨기기")
                        : PickLang("显示哈基米桌宠", "顯示哈基米桌寵", "Show Hakimi Pet", "ハキミを表示", "하키미 펫 표시");
                }
                if (_trayRelaunchThemeItem != null)
                {
                    _trayRelaunchThemeItem.Text = _cdpConnected
                        ? PickLang("🔄 重新挂载主题模式（重启 Antigravity）", "🔄 重新掛載主題模式（重啟 Antigravity）", "🔄 Reload Theme Mode (Relaunch Antigravity)", "🔄 テーマモード再読込（Antigravity 再起動）", "🔄 테마 모드 다시 마운트 (Antigravity 재시작)")
                        : PickLang("✨ 加载 4K 壁纸与主题（当前未挂载 · 点击启用）", "✨ 載入 4K 桌布與主題（目前未掛載 · 點擊啟用）", "✨ Enable 4K Theme & Buttons (Relaunch Antigravity)", "✨ 4K壁紙＆テーマを有効化（現在未接続）", "✨ 4K 배경·테마 활성화 (현재 미연결 · 클릭)");
                }
                if (_traySplashItem != null)
                {
                    _traySplashItem.Text = PickLang("✦ 预览反重力开屏动画", "✦ 預覽反重力開屏動畫", "✦ Preview Startup Splash", "✦ 起動スプラッシュを再生", "✦ 시작 오프닝 연출 미리보기");
                }
                if (_traySplashModeItem != null)
                {
                    string sm = (_splashMode ?? "full").ToLowerInvariant();
                    if (sm == "off")
                    {
                        _traySplashModeItem.Text = PickLang("开屏动画：已关闭（点击切换）", "開屏動畫：已關閉（點擊切換）", "Startup Splash: Off (Click to cycle)", "起動スプラッシュ：オフ（クリックで切替）", "시작 오프닝: 꺼짐 (클릭하여 전환)");
                    }
                    else if (sm == "fast")
                    {
                        _traySplashModeItem.Text = PickLang("开屏动画：极速 2.6s（点击切换）", "開屏動畫：極速 2.6s（點擊切換）", "Startup Splash: Fast 2.6s (Click to cycle)", "起動スプラッシュ：高速 2.6秒（クリックで切替）", "시작 오프닝: 고속 2.6초 (클릭하여 전환)");
                    }
                    else
                    {
                        _traySplashModeItem.Text = PickLang("开屏动画：完整 5s（点击切换）", "開屏動畫：完整 5s（點擊切換）", "Startup Splash: Full 5s (Click to cycle)", "起動スプラッシュ：標準 5秒（クリックで切替）", "시작 오프닝: 전체 5초 (클릭하여 전환)");
                    }
                }
                if (_trayDockModeItem != null)
                {
                    bool perched = string.Equals(_petDockMode, "composer", StringComparison.OrdinalIgnoreCase);
                    _trayDockModeItem.Text = perched
                        ? PickLang("让哈基米跳回桌面悬浮", "讓哈基米跳回桌面懸浮", "Pop Hakimi Back to Desktop", "ハキミをデスクトップへ戻す", "하키미를 데스크톱으로 꺼내기")
                        : PickLang("让哈基米趴到输入框", "讓哈基米趴到輸入框", "Perch Hakimi on Chat Box", "ハキミを入力欄に乗せる", "하키미를 입력창에 올리기");
                }
                if (_trayPanelItem != null)
                {
                    _trayPanelItem.Text = PickLang("打开 / 收起快捷面板", "開啟 / 收起快捷面板", "Toggle Quick Panel", "クイックパネルを開く / 閉じる", "빠른 패널 열기 / 닫기");
                }
                if (_trayDockItem != null)
                {
                    _trayDockItem.Text = PickLang("一键归位停靠", "一鍵歸位停靠", "Dock Pet to Corner", "所定位置へドック", "기본 위치로 도킹");
                }
                if (_trayQuitItem != null)
                {
                    _trayQuitItem.Text = PickLang("退出哈基米桌宠", "退出哈基米桌寵", "Quit Hakimi Pet", "ハキミを終了", "하키미 종료");
                }
                if (_trayIcon != null)
                {
                    string tip = !_cdpConnected
                        ? PickLang("哈基米 · 主题未挂载（右键一键启用）", "哈基米 · 主題未掛載（右鍵一鍵啟用）", "Hakimi · Theme detached (Right-click)", "ハキミ · テーマ未接続（右クリック）", "하키미 · 테마 미연결 (우클릭 활성화)")
                        : (_petEnabledOverall
                            ? PickLang("哈基米桌宠（左键隐藏 / 右键菜单）", "哈基米桌寵（左鍵隱藏 / 右鍵選單）", "Hakimi Pet (Click: hide / Right-click)", "ハキミ（左:隠す / 右:メニュー）", "하키미 펫 (좌클릭:숨김 / 우클릭:메뉴)")
                            : PickLang("哈基米桌宠（左键显示 / 右键菜单）", "哈基米桌寵（左鍵顯示 / 右鍵選單）", "Hakimi Pet (Click: show / Right-click)", "ハキミ（左:表示 / 右:メニュー）", "하키미 펫 (좌클릭:표시 / 우클릭:메뉴)"));
                    if (tip.Length > 62) tip = tip.Substring(0, 62);
                    _trayIcon.Text = tip;
                }
            }
            catch { }
        }

        private void TogglePetFromTray()
        {
            bool nextVis = !_petEnabledOverall;
            _petEnabledOverall = nextVis;
            bool perched = string.Equals(_petDockMode, "composer", StringComparison.OrdinalIgnoreCase);
            bool nextFloat = nextVis && !perched;
            ApplyVisibility(nextFloat, false, nextFloat);
            PostCompanion("/api/pet-toggle", "{\"visible\":" + (nextVis ? "true" : "false") + "}");
            UpdateTrayMenuText();
        }

        private void InitTrayIcon()
        {
            try
            {
                var menu = new ContextMenuStrip();
                _trayToggleItem = new ToolStripMenuItem("隐藏哈基米桌宠", null, delegate { TogglePetFromTray(); });
                _trayRelaunchThemeItem = new ToolStripMenuItem("✨ 加载 4K 壁纸与主题（当前未挂载 · 点击启用）", null, delegate
                {
                    TriggerThemedAntigravityRelaunch();
                });
                _traySplashItem = new ToolStripMenuItem("✦ 预览反重力开屏动画", null, delegate
                {
                    PostCompanion("/api/splash-preview", "{}");
                });
                _traySplashModeItem = new ToolStripMenuItem("开屏动画：完整 5s（点击切换）", null, delegate
                {
                    string cur = (_splashMode ?? "full").ToLowerInvariant();
                    string next = cur == "full" ? "fast" : (cur == "fast" ? "off" : "full");
                    _splashMode = next;
                    PostCompanion("/api/pet-prefs", "{\"splashMode\":\"" + next + "\"}");
                    UpdateTrayMenuText();
                });
                _trayDockModeItem = new ToolStripMenuItem("让哈基米趴到输入框", null, delegate
                {
                    bool perched = string.Equals(_petDockMode, "composer", StringComparison.OrdinalIgnoreCase);
                    string nextMode = perched ? "desktop" : "composer";
                    _petDockMode = nextMode;
                    _petEnabledOverall = true;
                    ApplyVisibility(nextMode == "desktop", false, nextMode == "desktop");
                    PostCompanion("/api/pet-dock", "{\"dockMode\":\"" + nextMode + "\"}");
                    UpdateTrayMenuText();
                });
                _trayPanelItem = new ToolStripMenuItem("打开 / 收起快捷面板", null, delegate
                {
                    if (string.Equals(_petDockMode, "composer", StringComparison.OrdinalIgnoreCase))
                    {
                        _petDockMode = "desktop";
                        _petEnabledOverall = true;
                        ApplyVisibility(true, false, false);
                        PostCompanion("/api/pet-dock", "{\"dockMode\":\"desktop\",\"openPanel\":true}");
                        UpdateTrayMenuText();
                        return;
                    }
                    if (!_isPetVisible)
                    {
                        _petEnabledOverall = true;
                        ApplyVisibility(true, false, false);
                        PostCompanion("/api/pet-toggle", "{\"visible\":true}");
                    }
                    SetPanelOpenState(!_isPanelOpen);
                });
                _trayDockItem = new ToolStripMenuItem("一键归位停靠", null, delegate
                {
                    _petEnabledOverall = true;
                    if (string.Equals(_petDockMode, "composer", StringComparison.OrdinalIgnoreCase))
                    {
                        _petDockMode = "desktop";
                        ApplyVisibility(true, false, false);
                        PostCompanion("/api/pet-dock", "{\"dockMode\":\"desktop\"}");
                    }
                    else if (!_isPetVisible)
                    {
                        ApplyVisibility(true, false, false);
                        PostCompanion("/api/pet-toggle", "{\"visible\":true}");
                    }
                    DockToAntigravity();
                    UpdateTrayMenuText();
                });
                _trayQuitItem = new ToolStripMenuItem("退出哈基米桌宠", null, delegate { QuitPetFromUser(); });
                menu.Items.Add(_trayToggleItem);
                menu.Items.Add(_trayRelaunchThemeItem);
                menu.Items.Add(_traySplashItem);
                menu.Items.Add(_traySplashModeItem);
                menu.Items.Add(new ToolStripSeparator());
                menu.Items.Add(_trayDockModeItem);
                menu.Items.Add(_trayPanelItem);
                menu.Items.Add(_trayDockItem);
                menu.Items.Add(new ToolStripSeparator());
                menu.Items.Add(_trayQuitItem);

                _trayIcon = new NotifyIcon();
                _trayIcon.Icon = CreateStarGemTrayIcon();
                _trayIcon.ContextMenuStrip = menu;
                _trayIcon.MouseClick += delegate(object sender, MouseEventArgs e)
                {
                    if (e.Button == MouseButtons.Left) TogglePetFromTray();
                };
                _trayIcon.BalloonTipClicked += delegate
                {
                    TriggerThemedAntigravityRelaunch();
                };
                _trayIcon.Visible = true;
                UpdateTrayMenuText();
            }
            catch (Exception ex)
            {
                Log("InitTrayIcon warning: " + ex.Message);
            }
        }

        private void Log(string msg)
        {
            try
            {
                string line = "[" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "] [floating-pet-win] " + msg + "\r\n";
                File.AppendAllText(_logPath, line, Encoding.UTF8);
            }
            catch { }
        }

        private static long NowMs()
        {
            return DateTime.UtcNow.Ticks / TimeSpan.TicksPerMillisecond;
        }

        private static int ScalePx(double logical, double scale)
        {
            return (int)Math.Round(logical * scale);
        }

        private static bool IsLeftButtonDown()
        {
            int vk = Native.GetSystemMetrics(Native.SM_SWAPBUTTON) != 0 ? Native.VK_RBUTTON : Native.VK_LBUTTON;
            return (Native.GetAsyncKeyState(vk) & 0x8000) != 0;
        }

        private void CalcPetLogicalDims(int sizeH, out int w, out int h)
        {
            w = Math.Max(MIN_STAGE_W, (int)Math.Round(sizeH * ASPECT) + 56);
            h = sizeH + EXTRA_H;
        }

        private void GetCurrentPetLogicalDims(out int w, out int h)
        {
            if (_isOrbMode)
            {
                w = ORB_SIZE;
                h = ORB_SIZE;
            }
            else
            {
                CalcPetLogicalDims(_savedSizeH, out w, out h);
            }
        }

        private void HydrateInitialPrefs()
        {
            try
            {
                string prefsPath = Path.Combine(_baseDir, "prefs.json");
                if (!File.Exists(prefsPath)) return;
                _lastPrefsWriteUtc = File.GetLastWriteTimeUtc(prefsPath);
                string raw = File.ReadAllText(prefsPath, Encoding.UTF8);
                var obj = _json.DeserializeObject(raw) as Dictionary<string, object>;
                if (obj == null) return;
                object v;
                if (obj.TryGetValue("sizePx", out v) && v != null)
                {
                    int sz = Convert.ToInt32(v, CultureInfo.InvariantCulture);
                    _savedSizeH = Math.Max(180, Math.Min(340, sz));
                }
                if (obj.TryGetValue("language", out v) && v is string && !string.IsNullOrEmpty((string)v))
                {
                    _lang = (string)v;
                }
                if (obj.TryGetValue("bgEnabled", out v) && v is bool)
                {
                    _bgEnabled = (bool)v;
                }
                if (obj.TryGetValue("boundToAgy", out v) && v is bool)
                {
                    _boundToAgy = (bool)v;
                }
                if (obj.TryGetValue("petDockMode", out v) && v is string)
                {
                    string dm = (string)v;
                    _petDockMode = string.Equals(dm, "composer", StringComparison.OrdinalIgnoreCase) ? "composer" : "desktop";
                }
                if (obj.TryGetValue("language", out v) && v is string && !string.IsNullOrEmpty((string)v))
                {
                    _lang = (string)v;
                }
                if (obj.TryGetValue("bgEnabled", out v) && v is bool)
                {
                    _bgEnabled = (bool)v;
                }
                    if (obj.TryGetValue("petVisible", out v) && v is bool)
                {
                    _petEnabledOverall = (bool)v;
                }
                object orbObj;
                if (obj.TryGetValue("orbPosWin", out orbObj) && orbObj is Dictionary<string, object>)
                {
                    var od = (Dictionary<string, object>)orbObj;
                    double oxv, oyv;
                    if (TryGetDouble(od, "x", out oxv) && TryGetDouble(od, "y", out oyv))
                    {
                        _savedOrbX = (int)Math.Round(oxv);
                        _savedOrbY = (int)Math.Round(oyv);
                        _hasSavedOrbPos = true;
                    }
                }
                _isPetVisible = _petEnabledOverall && !string.Equals(_petDockMode, "composer", StringComparison.OrdinalIgnoreCase);
                object popObj;
                if (_isPetVisible && obj.TryGetValue("popOutAt", out popObj) && popObj is Dictionary<string, object>)
                {
                    var pop = (Dictionary<string, object>)popObj;
                    long popTs = 0;
                    object tsObj;
                    if (pop.TryGetValue("ts", out tsObj) && tsObj != null)
                    {
                        try { popTs = Convert.ToInt64(tsObj, CultureInfo.InvariantCulture); } catch { }
                    }
                    long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    if (popTs > 0 && (nowMs - popTs) < 5000)
                    {
                        _lastPopOutTs = popTs;
                        _composerSnapCooldownUntil = NowMs() + 1400;
                        object atCurObj;
                        if (pop.TryGetValue("atCursor", out atCurObj) && atCurObj is bool && (bool)atCurObj)
                        {
                            _initialPopAtCursor = true;
                        }
                        object openPanelObj;
                        if (pop.TryGetValue("openPanel", out openPanelObj) && openPanelObj is bool && (bool)openPanelObj)
                        {
                            _pendingInitialOpenPanel = true;
                        }
                    }
                }
            }
            catch { }
        }

        private void InitWebView2()
        {
            try
            {
                // Allow WebAudio & WAV effects to play without first-click gesture block
                string prevArgs = Environment.GetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") ?? "";
                if (prevArgs.IndexOf("autoplay-policy", StringComparison.OrdinalIgnoreCase) < 0)
                {
                    Environment.SetEnvironmentVariable(
                        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
                        (prevArgs + " --autoplay-policy=no-user-gesture-required").Trim()
                    );
                }

                string udf = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "AntigravityHakimiPet",
                    "WebView2"
                );
                try { Directory.CreateDirectory(udf); } catch { }

                _envHandler = new ActionEnvHandler(OnEnvironmentCreated);

                // Prefer WebView2Loader.dll if colocated, else directly invoke installed EdgeWebView2 runtime
                string loaderPath = Path.Combine(_baseDir, "WebView2Loader.dll");
                if (File.Exists(loaderPath))
                {
                    IntPtr hLoader = Native.LoadLibrary(loaderPath);
                    if (hLoader != IntPtr.Zero)
                    {
                        IntPtr pFn = Native.GetProcAddress(hLoader, "CreateCoreWebView2EnvironmentWithOptions");
                        if (pFn != IntPtr.Zero)
                        {
                            var fn = (CreateEnvLoaderDel)Marshal.GetDelegateForFunctionPointer(pFn, typeof(CreateEnvLoaderDel));
                            int hrL = fn(null, udf, IntPtr.Zero, _envHandler);
                            if (hrL == 0)
                            {
                                Log("Initializing via WebView2Loader.dll");
                                return;
                            }
                            Log("WebView2Loader.dll returned hr=0x" + hrL.ToString("X"));
                        }
                    }
                }

                int runtimeType;
                string dllPath = FindEmbeddedWebViewDll(out runtimeType);
                if (string.IsNullOrEmpty(dllPath))
                {
                    Log("FATAL: Edge WebView2 Runtime not found on this machine.");
                    Environment.ExitCode = 2;
                    ExitThread();
                    return;
                }

                IntPtr hMod = Native.LoadLibrary(dllPath);
                if (hMod == IntPtr.Zero)
                {
                    Log("FATAL: LoadLibrary failed for " + dllPath + " err=" + Marshal.GetLastWin32Error());
                    Environment.ExitCode = 3;
                    ExitThread();
                    return;
                }

                IntPtr pInternal = Native.GetProcAddress(hMod, "CreateWebViewEnvironmentWithOptionsInternal");
                if (pInternal == IntPtr.Zero)
                {
                    Log("FATAL: CreateWebViewEnvironmentWithOptionsInternal export missing in " + dllPath);
                    Environment.ExitCode = 4;
                    ExitThread();
                    return;
                }

                var createInternal = (CreateEnvInternalDel)Marshal.GetDelegateForFunctionPointer(pInternal, typeof(CreateEnvInternalDel));
                int hr = createInternal(false, runtimeType, udf, IntPtr.Zero, _envHandler);
                if (hr != 0)
                {
                    Log("FATAL: CreateWebViewEnvironmentWithOptionsInternal failed hr=0x" + hr.ToString("X"));
                    Environment.ExitCode = 5;
                    ExitThread();
                    return;
                }
                Log("Initializing WebView2 (runtimeType=" + runtimeType + ") via " + dllPath);
            }
            catch (Exception ex)
            {
                Log("FATAL InitWebView2 exception: " + ex);
                Environment.ExitCode = 6;
                ExitThread();
            }
        }

        private static string FindEmbeddedWebViewDll(out int runtimeType)
        {
            runtimeType = 0;
            // 1. Registry-reported Evergreen WebView2 Runtime version
            string regVer = ReadWebView2RegistryVersion();
            string[] wv2Roots = {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\EdgeWebView\Application"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\EdgeWebView\Application"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\EdgeWebView\Application")
            };
            if (!string.IsNullOrEmpty(regVer))
            {
                foreach (var root in wv2Roots)
                {
                    string cand = Path.Combine(root, regVer, @"EBWebView\x64\EmbeddedBrowserWebView.dll");
                    if (File.Exists(cand)) { runtimeType = 0; return cand; }
                }
            }
            // 2. Scan WebView2 Runtime directories by highest version
            string foundWv2 = ScanLatestEmbeddedDll(wv2Roots);
            if (!string.IsNullOrEmpty(foundWv2)) { runtimeType = 0; return foundWv2; }

            // 3. Fallback: Microsoft Edge browser installation
            string[] edgeRoots = {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\Edge\Application")
            };
            string foundEdge = ScanLatestEmbeddedDll(edgeRoots);
            if (!string.IsNullOrEmpty(foundEdge)) { runtimeType = 1; return foundEdge; }

            return null;
        }

        private static string ReadWebView2RegistryVersion()
        {
            string[] subKeys = {
                @"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
                @"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
            };
            RegistryKey[] hives = { Registry.LocalMachine, Registry.CurrentUser };
            foreach (var hive in hives)
            {
                foreach (var sk in subKeys)
                {
                    try
                    {
                        using (var k = hive.OpenSubKey(sk))
                        {
                            if (k != null)
                            {
                                var pv = k.GetValue("pv") as string;
                                if (!string.IsNullOrEmpty(pv) && pv != "0.0.0.0") return pv;
                            }
                        }
                    }
                    catch { }
                }
            }
            return null;
        }

        private static string ScanLatestEmbeddedDll(string[] roots)
        {
            Version bestVer = null;
            string bestPath = null;
            foreach (var root in roots)
            {
                if (!Directory.Exists(root)) continue;
                string[] dirs;
                try { dirs = Directory.GetDirectories(root); } catch { continue; }
                foreach (var dir in dirs)
                {
                    string cand = Path.Combine(dir, @"EBWebView\x64\EmbeddedBrowserWebView.dll");
                    if (!File.Exists(cand)) continue;
                    string name = Path.GetFileName(dir);
                    Version v;
                    if (!Version.TryParse(name, out v)) v = new Version(0, 0, 0, 0);
                    if (bestVer == null || v > bestVer)
                    {
                        bestVer = v;
                        bestPath = cand;
                    }
                }
            }
            return bestPath;
        }

        private void OnEnvironmentCreated(int hr, ICoreWebView2Environment env)
        {
            if (hr != 0 || env == null)
            {
                Log("FATAL: Environment creation failed hr=0x" + hr.ToString("X"));
                Environment.ExitCode = 7;
                ExitThread();
                return;
            }
            _env = env;
            try
            {
                string ver;
                if (env.get_BrowserVersionString(out ver) == 0) Log("WebView2 ready: v" + ver);
            }
            catch { }

            _petCtrlHandler = new ActionCtrlHandler(OnPetControllerCreated);
            _panelCtrlHandler = new ActionCtrlHandler(OnPanelControllerCreated);
            env.CreateCoreWebView2Controller(_petWin.Handle, _petCtrlHandler);
            env.CreateCoreWebView2Controller(_panelWin.Handle, _panelCtrlHandler);
        }

        private void ConfigureController(ICoreWebView2Controller ctrl, FloatingHostForm host, bool initiallyVisible, string url, ActionMsgHandler msgHandler, out ICoreWebView2 wvOut)
        {
            wvOut = null;
            host.Controller = ctrl;
            var ctrl2 = ctrl as ICoreWebView2Controller2;
            if (ctrl2 != null)
            {
                var transparent = new COREWEBVIEW2_COLOR { A = 0, R = 0, G = 0, B = 0 };
                ctrl2.put_DefaultBackgroundColor(transparent);
            }
            host.ApplyGlassTransparency();
            host.SyncWebViewBounds();
            ctrl.put_IsVisible(initiallyVisible);
            ICoreWebView2 wv;
            if (ctrl.get_CoreWebView2(out wv) == 0 && wv != null)
            {
                wvOut = wv;
                try
                {
                    ICoreWebView2Settings settings;
                    if (wv.get_Settings(out settings) == 0 && settings != null)
                    {
                        settings.put_IsScriptEnabled(true);
                        settings.put_IsWebMessageEnabled(true);
                        settings.put_AreDefaultScriptDialogsEnabled(false);
                        settings.put_IsStatusBarEnabled(false);
                        settings.put_AreDefaultContextMenusEnabled(false);
                        settings.put_IsZoomControlEnabled(false);
                        settings.put_IsBuiltInErrorPageEnabled(false);
                    }
                }
                catch { }
                long tok;
                wv.add_WebMessageReceived(msgHandler, out tok);
                wv.Navigate(url);
            }
        }

        private void OnPetControllerCreated(int hr, ICoreWebView2Controller ctrl)
        {
            if (hr != 0 || ctrl == null)
            {
                Log("FATAL: Pet controller failed hr=0x" + hr.ToString("X"));
                Environment.ExitCode = 8;
                ExitThread();
                return;
            }
            _petCtrl = ctrl;
            ConfigureController(ctrl, _petWin, true, "http://127.0.0.1:" + _port + "/pet-window.html", _petMsgHandler, out _petWv);
            _fastTimer.Start();
            _bindTimer.Start();
            SyncBindingTick();
            Log("Pet WebView2 mounted (port=" + _port + ", boundToAgy=" + _boundToAgy + ")");
        }

        private void OnPanelControllerCreated(int hr, ICoreWebView2Controller ctrl)
        {
            if (hr != 0 || ctrl == null)
            {
                Log("WARN: Panel controller failed hr=0x" + hr.ToString("X"));
                return;
            }
            _panelCtrl = ctrl;
            ConfigureController(ctrl, _panelWin, _isPanelOpen, "http://127.0.0.1:" + _port + "/pet-window.html?view=panel", _panelMsgHandler, out _panelWv);
            Log("Panel WebView2 mounted");
            if (_pendingInitialOpenPanel && _isPetVisible)
            {
                _pendingInitialOpenPanel = false;
                SetPanelOpenState(true);
            }
        }

        private void EvalPetJs(string code)
        {
            if (_petWv == null) return;
            try { _petWv.ExecuteScript(code, _noopExecHandler); } catch { }
        }

        private void SetWinIgnoresMouse(bool ignore)
        {
            if (ignore == _lastIgnoresMouse) return;
            _lastIgnoresMouse = ignore;
            if (!_petWin.IsHandleCreated) return;
            try
            {
                long ex = Native.GetWindowLongPtr(_petWin.Handle, Native.GWL_EXSTYLE).ToInt64();
                ex |= Native.WS_EX_LAYERED | Native.WS_EX_TOOLWINDOW | Native.WS_EX_TOPMOST | Native.WS_EX_NOACTIVATE;
                if (ignore) ex |= Native.WS_EX_TRANSPARENT;
                else ex &= ~Native.WS_EX_TRANSPARENT;
                Native.SetWindowLongPtr(_petWin.Handle, Native.GWL_EXSTYLE, new IntPtr(ex));
            }
            catch { }
        }

        private void SetPanelIgnoresMouse(bool ignore)
        {
            if (ignore == _lastPanelIgnoresMouse) return;
            _lastPanelIgnoresMouse = ignore;
            if (!_panelWin.IsHandleCreated) return;
            try
            {
                long ex = Native.GetWindowLongPtr(_panelWin.Handle, Native.GWL_EXSTYLE).ToInt64();
                ex |= Native.WS_EX_LAYERED | Native.WS_EX_TOOLWINDOW | Native.WS_EX_TOPMOST;
                if (ignore) ex |= Native.WS_EX_TRANSPARENT;
                else ex &= ~Native.WS_EX_TRANSPARENT;
                Native.SetWindowLongPtr(_panelWin.Handle, Native.GWL_EXSTYLE, new IntPtr(ex));
            }
            catch { }
        }

        private void SyncPanelHitTestAtPoint(POINT m, double scale)
        {
            if (!_isPanelOpen || !_panelWin.IsHandleCreated) return;
            if (!_lastPanelIgnoresMouse && IsLeftButtonDown()) return;
            RECT pf;
            if (!Native.GetWindowRect(_panelWin.Handle, out pf)) return;
            int padX = ScalePx(PANEL_PAD_X, scale);
            int padT = ScalePx(PANEL_PAD_T, scale);
            int padB = ScalePx(PANEL_PAD_B, scale);
            bool inPanelWin = m.X >= pf.Left && m.X < pf.Right && m.Y >= pf.Top && m.Y < pf.Bottom;
            bool inPanelCard =
                m.X >= pf.Left + padX - 1 &&
                m.X <= pf.Right - padX + 1 &&
                m.Y >= pf.Top + padT - 1 &&
                m.Y <= pf.Bottom - padB + 1;
            SetPanelIgnoresMouse(inPanelWin && !inPanelCard);
        }

        private void SetPetWindowPhysicalRect(int x, int y, int w, int h)
        {
            if (!_petWin.IsHandleCreated) return;
            Native.SetWindowPos(_petWin.Handle, Native.HWND_TOPMOST, x, y, w, h, Native.SWP_NOACTIVATE);
            _petWin.SyncWebViewBounds();
        }

        private void MovePetWindowOrigin(int x, int y)
        {
            if (!_petWin.IsHandleCreated) return;
            Native.SetWindowPos(_petWin.Handle, IntPtr.Zero, x, y, 0, 0, Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
            if (_petCtrl != null)
            {
                try { _petCtrl.NotifyParentWindowPositionChanged(); } catch { }
            }
        }

        private void SetPanelWindowPhysicalRect(int x, int y, int w, int h)
        {
            if (!_panelWin.IsHandleCreated) return;
            Native.SetWindowPos(_panelWin.Handle, Native.HWND_TOPMOST, x, y, w, h, Native.SWP_NOACTIVATE);
            _panelWin.SyncWebViewBounds();
        }

        private void ShowPetWindowNoActivate()
        {
            if (!_petWin.IsHandleCreated) return;
            Native.ShowWindow(_petWin.Handle, Native.SW_SHOWNOACTIVATE);
            Native.SetWindowPos(_petWin.Handle, Native.HWND_TOPMOST, 0, 0, 0, 0, Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE | Native.SWP_SHOWWINDOW);
            if (_petCtrl != null) { try { _petCtrl.put_IsVisible(true); } catch { } }
            _isShowingOnScreen = true;
        }

        private void HidePetWindow()
        {
            if (!_petWin.IsHandleCreated) return;
            if (_petCtrl != null) { try { _petCtrl.put_IsVisible(false); } catch { } }
            Native.ShowWindow(_petWin.Handle, Native.SW_HIDE);
            _isShowingOnScreen = false;
        }

        private void ShowPanelWindow()
        {
            if (!_panelWin.IsHandleCreated) return;
            SetPanelIgnoresMouse(false);
            PositionPanelNearPet();
            if (_panelCtrl != null) { try { _panelCtrl.put_IsVisible(true); } catch { } }
            Native.ShowWindow(_panelWin.Handle, Native.SW_SHOW);
            Native.SetWindowPos(_panelWin.Handle, Native.HWND_TOPMOST, 0, 0, 0, 0, Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_SHOWWINDOW);
            Native.SetForegroundWindow(_panelWin.Handle);
            if (_panelCtrl != null) { try { _panelCtrl.MoveFocus(0); } catch { } }
        }

        private void HidePanelWindow()
        {
            if (!_panelWin.IsHandleCreated) return;
            SetPanelIgnoresMouse(false);
            if (_panelCtrl != null) { try { _panelCtrl.put_IsVisible(false); } catch { } }
            Native.ShowWindow(_panelWin.Handle, Native.SW_HIDE);
        }

        private void OnPetDpiChanged()
        {
            try
            {
                RECT r;
                if (!Native.GetWindowRect(_petWin.Handle, out r)) return;
                double scale = Native.GetDpiScale(_petWin.Handle);
                int logW, logH;
                GetCurrentPetLogicalDims(out logW, out logH);
                SetPetWindowPhysicalRect(r.Left, r.Top, ScalePx(logW, scale), ScalePx(logH, scale));
                if (_isPanelOpen) PositionPanelNearPet();
            }
            catch { }
        }

        private void DecodeAlphaMaskHex(int w, int h, string hex)
        {
            int total = w * h;
            if (total <= 0 || string.IsNullOrEmpty(hex)) return;
            var arr = new byte[total];
            int len = hex.Length;
            for (int i = 0; i < len; i++)
            {
                char c = hex[i];
                int nib = 0;
                if (c >= '0' && c <= '9') nib = c - '0';
                else if (c >= 'a' && c <= 'f') nib = 10 + (c - 'a');
                else if (c >= 'A' && c <= 'F') nib = 10 + (c - 'A');
                int idxBase = i * 4;
                for (int b = 0; b < 4; b++)
                {
                    if (idxBase + b < total) arr[idxBase + b] = (byte)((nib >> b) & 1);
                }
            }
            _alphaMaskW = w;
            _alphaMaskH = h;
            _alphaMaskBits = arr;
        }

        private bool CheckSyncAlphaMask(double relTopX, double relTopY, double winW, double winH)
        {
            double catW = Math.Round(_savedSizeH * ASPECT);
            double catX0 = (winW - catW) / 2.0;
            double catY0 = 50.0;
            double nx = (relTopX - catX0) / catW;
            double ny = (relTopY - catY0) / _savedSizeH;
            if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return false;
            if (_alphaMaskBits != null && _alphaMaskW > 0 && _alphaMaskH > 0)
            {
                double fx = nx * _alphaMaskW - 0.5;
                double fy = ny * _alphaMaskH - 0.5;
                int x0 = Math.Max(0, Math.Min(_alphaMaskW - 1, (int)Math.Floor(fx)));
                int y0 = Math.Max(0, Math.Min(_alphaMaskH - 1, (int)Math.Floor(fy)));
                int x1 = Math.Min(_alphaMaskW - 1, x0 + 1);
                int y1 = Math.Min(_alphaMaskH - 1, y0 + 1);
                for (int py = y0; py <= y1; py++)
                {
                    for (int px = x0; px <= x1; px++)
                    {
                        if (_alphaMaskBits[py * _alphaMaskW + px] != 0) return true;
                    }
                }
                return false;
            }
            return nx >= 0.35 && nx <= 0.65 && ny >= 0.22 && ny <= 0.96;
        }

        private void OnProbeHitResult(int hr, string resultJson)
        {
            _probeHitPending = false;
            if (hr != 0 || string.IsNullOrEmpty(resultJson)) return;
            if (!_isShowingOnScreen || _nativeDragging || _dragArmed || _isOrbMode || _wandActive) return;
            if (!_wasInsideWin) return;
            if (!_lastIgnoresMouse && IsLeftButtonDown()) return;
            string trimmed = resultJson.Trim();
            if (trimmed == "1") SetWinIgnoresMouse(false);
            else if (trimmed == "0") SetWinIgnoresMouse(true);
        }

        private bool ComputeWindowsComposerSnapZone(out RECT zone)
        {
            zone = new RECT();
            try
            {
                if (!_compRectValid || NowMs() < _composerSnapCooldownUntil) return false;
                IntPtr agyHwnd;
                RECT agyR;
                HashSet<uint> agyPids;
                if (!FindAntigravityMainWindow(out agyHwnd, out agyR, out agyPids)) return false;
                if (agyHwnd == IntPtr.Zero || agyR.Width < 200 || agyR.Height < 200) return false;
                zone.Left = agyR.Left + (int)Math.Round(agyR.Width * _compRelLeft);
                zone.Top = agyR.Top + (int)Math.Round(agyR.Height * _compRelTop);
                zone.Right = agyR.Left + (int)Math.Round(agyR.Width * _compRelRight);
                zone.Bottom = agyR.Top + (int)Math.Round(agyR.Height * _compRelBottom);
                return zone.Width >= 80 && zone.Height >= 20;
            }
            catch { return false; }
        }

        // Computes IDE-bound window-origin bounds compensated for the transparent stage margins
        // around the centered pet sprite (MIN_STAGE_W / catY0=50 / EXTRA_H=104), so the visible
        // sprite sits flush against the Antigravity window edges while staying below the top bar.
        private static void GetIdePetBounds(RECT agyRect, RECT workArea, int winW, int winH, double scale, out int minX, out int maxX, out int minY, out int maxY)
        {
            int insetX = (int)Math.Round(winW * 0.27);
            int topAllow = ScalePx(6, scale);
            int bottomAllow = ScalePx(36, scale);
            minX = Math.Max(workArea.Left - insetX, agyRect.Left - insetX);
            maxX = Math.Min(workArea.Right - winW + insetX, agyRect.Right - winW + insetX);
            if (maxX < minX) maxX = minX;
            minY = Math.Max(workArea.Top - topAllow, agyRect.Top - topAllow);
            maxY = Math.Min(workArea.Bottom - winH + bottomAllow, agyRect.Bottom - winH + bottomAllow);
            if (maxY < minY) maxY = minY;
        }

        private static int GetSideDockTargetX(string edge, bool peeking, int minX, int maxX, int winW)
        {
            int tuckOffset = (int)Math.Round(winW * 0.20);
            if (edge == "left") return peeking ? minX : (minX - tuckOffset);
            if (edge == "right") return peeking ? maxX : (maxX + tuckOffset);
            return minX;
        }

        private void ClearSideDock()
        {
            _sideDockEdge = "";
            _sideDockPeeking = false;
            _sideDockAnimActive = false;
            _dragMagnetEdge = "";
        }

        private void BeginNativeDrag(POINT dm, double scale, bool hasGrab, double rawGrabX, double rawGrabY, bool hasGrabTop, double rawGrabTop, bool fromArm)
        {
            _dragArmed = false;
            _nativeStrolling = false;
            _nativeStrollVx = 0;
            _nativeStrollVy = 0;
            RECT df;
            Native.GetWindowRect(_petWin.Handle, out df);
            int logW, logH;
            GetCurrentPetLogicalDims(out logW, out logH);
            double grabTopCss = hasGrabTop ? rawGrabTop : (logH - rawGrabY);

            _nativeDragging = true;
            _dragSawNativeBtnDown = IsLeftButtonDown();
            if (!_dragSawNativeBtnDown && !_dragUipiLogged)
            {
                _dragUipiLogged = true;
                Log("Drag started with GetAsyncKeyState=0 (UIPI/elevated foreground or virtual input); using DOM pointer release fallback");
            }
            _sideDockAnimActive = false;
            _dragMagnetEdge = _sideDockEdge;
            _landCoastActive = false;
            _landCoastVx = 0;
            _hasLandCoastWa = false;
            _dragVelX = 0;
            _dragVelY = 0;
            _dragTiltZeroSent = true;
            SetWinIgnoresMouse(false);
            _dragActiveWa = Native.GetWorkAreaForPoint(dm);
            _hasDragActiveWa = true;
            _dragMouseStartX = dm.X;
            _dragMouseStartY = dm.Y;
            _dragWinStartX = (hasGrab || hasGrabTop) ? (dm.X - ScalePx(rawGrabX, scale)) : df.Left;
            _dragWinStartY = (hasGrab || hasGrabTop) ? (dm.Y - ScalePx(grabTopCss, scale)) : df.Top;
            _dragLastMX = dm.X;
            _dragLastMY = dm.Y;
            _dragLastTickMs = NowMs();
            _dragShakeDir = 0;
            _dragShakeFlips = 0;
            _dragShakeAt = _dragLastTickMs;
            _dragDizzySent = false;
            _hasDragSnapZone = !_isOrbMode && ComputeWindowsComposerSnapZone(out _dragSnapZone);
            _dragNearComposer = false;
            _dragSnapLastSentPct = -1;
            if (fromArm)
            {
                EvalPetJs("window.__petNativeDragPromote && window.__petNativeDragPromote();");
            }
        }

        private void FinishNativeDrag()
        {
            _dragArmed = false;
            _dragArmSawNativeBtnDown = false;
            if (!_nativeDragging) return;
            _nativeDragging = false;
            _dragSawNativeBtnDown = false;
            _hasStrollSub = false;
            bool didSnapComposer = _dragNearComposer && _hasDragSnapZone && !_isOrbMode;
            int snapPct = _dragSnapRelPct;
            _hasDragSnapZone = false;
            _dragNearComposer = false;
            _dragSnapLastSentPct = -1;
            if (didSnapComposer)
            {
                _dragVelX = 0;
                _dragVelY = 0;
                _dragTiltZeroSent = true;
                _hasDragActiveWa = false;
                _landCoastActive = false;
                _landCoastVx = 0;
                _hasLandCoastWa = false;
                EvalPetJs("window.__petSetSnapPreview && window.__petSetSnapPreview(false);");
                EvalPetJs("window.__petDragEnd && window.__petDragEnd(0,0);");
                PostCompanion("/api/composer-snap-hover", "{\"active\":false}");
                _petDockMode = "composer";
                _petEnabledOverall = true;
                ClearSideDock();
                ApplyVisibility(false, false, false);
                PostCompanion("/api/pet-dock", "{\"dockMode\":\"composer\",\"snapped\":true,\"perchPct\":" + snapPct.ToString(CultureInfo.InvariantCulture) + "}");
                UpdateTrayMenuText();
                return;
            }
            EvalPetJs("window.__petSetSnapPreview && window.__petSetSnapPreview(false);");
            PostCompanion("/api/composer-snap-hover", "{\"active\":false}");
            double rvx = Math.Max(-18.0, Math.Min(18.0, _dragVelX));
            double rvy = Math.Max(-18.0, Math.Min(18.0, _dragVelY));
            _dragVelX = 0;
            _dragVelY = 0;
            _dragTiltZeroSent = true;
            RECT lockWa = _hasDragActiveWa ? _dragActiveWa : Native.GetWorkAreaForWindow(_petWin.Handle);
            _hasDragActiveWa = false;
            // Side magnet + edge tuck: releasing the pet within 96px of the IDE's visible left/right edge
            // (or while magnetically latched) docks her to that edge and smoothly tucks her partway in
            // until the cursor hovers to peek or drags her back off.
            bool snappedSide = false;
            string latchedEdge = _dragMagnetEdge;
            _dragMagnetEdge = "";
            RECT petRectEnd;
            if (!_isOrbMode && _boundToAgy && _hasLastAgyRect && Native.GetWindowRect(_petWin.Handle, out petRectEnd))
            {
                double scaleEnd = Native.GetDpiScale(_petWin.Handle);
                int magnetReleasePx = ScalePx(96, scaleEnd);
                int leftTarget, rightTarget, minYEnd, maxYEnd;
                GetIdePetBounds(_lastAgyRect, lockWa, petRectEnd.Width, petRectEnd.Height, scaleEnd, out leftTarget, out rightTarget, out minYEnd, out maxYEnd);
                int distLeft = Math.Abs(petRectEnd.Left - leftTarget);
                int distRight = Math.Abs(petRectEnd.Left - rightTarget);
                int clampedY = Math.Max(minYEnd, Math.Min(maxYEnd, petRectEnd.Top));
                string chosenEdge = "";
                if (!string.IsNullOrEmpty(latchedEdge))
                {
                    chosenEdge = latchedEdge;
                }
                else if (distLeft <= magnetReleasePx || distRight <= magnetReleasePx)
                {
                    chosenEdge = distLeft <= distRight ? "left" : "right";
                }
                if (!string.IsNullOrEmpty(chosenEdge))
                {
                    _sideDockEdge = chosenEdge;
                    _sideDockPeeking = false;
                    _sideDockLastHoverMs = 0;
                    _sideDockAnimX = petRectEnd.Left;
                    _sideDockAnimActive = true;
                    _sideDockLastTickMs = NowMs();
                    _nativeStrolling = false;
                    _nativeStrollVx = 0;
                    _nativeStrollVy = 0;
                    if (clampedY != petRectEnd.Top)
                    {
                        MovePetWindowOrigin(petRectEnd.Left, clampedY);
                    }
                    _savedFullX = GetSideDockTargetX(chosenEdge, false, leftTarget, rightTarget, petRectEnd.Width);
                    _savedFullY = clampedY;
                    _strollSubX = petRectEnd.Left;
                    _strollSubY = clampedY;
                    _hasStrollSub = true;
                    if (_isPanelOpen) PositionPanelNearPet();
                    snappedSide = true;
                }
                else
                {
                    ClearSideDock();
                }
            }
            else
            {
                ClearSideDock();
            }
            if (!snappedSide && Math.Abs(rvx) >= 1.6 && !_isOrbMode)
            {
                RECT curF;
                if (Native.GetWindowRect(_petWin.Handle, out curF))
                {
                    _landCoastSubX = curF.Left;
                }
                _landCoastActive = true;
                _landCoastWa = (_boundToAgy && _hasLastAgyRect) ? _lastAgyRect : lockWa;
                _hasLandCoastWa = true;
                _landCoastVx = Math.Max(-4.2, Math.Min(4.2, rvx * 0.24));
                _landCoastLastMs = NowMs();
                _landCoastUntil = _landCoastLastMs + 135;
            }
            else
            {
                _landCoastActive = false;
                _landCoastVx = 0;
                _hasLandCoastWa = false;
            }
            if (_isOrbMode && _hasSavedOrbPos)
            {
                PostCompanion(
                    "/api/pet-prefs",
                    "{\"orbPosWin\":{\"x\":" + _savedOrbX.ToString(CultureInfo.InvariantCulture) + ",\"y\":" + _savedOrbY.ToString(CultureInfo.InvariantCulture) + "}}"
                );
            }
            EvalPetJs(
                "window.__petDragEnd && window.__petDragEnd(" +
                rvx.ToString("F1", CultureInfo.InvariantCulture) + "," +
                rvy.ToString("F1", CultureInfo.InvariantCulture) + ");"
            );
        }

        private void FastMotionTick()
        {
            try
            {
                if (!_isShowingOnScreen || !_petWin.IsHandleCreated) return;
                RECT f;
                if (!Native.GetWindowRect(_petWin.Handle, out f)) return;
                double scale = Native.GetDpiScale(_petWin.Handle);
                POINT m;
                Native.GetCursorPos(out m);
                if (_isPanelOpen) SyncPanelHitTestAtPoint(m, scale);

                // Native 120Hz drag auto-promotion: if cursor pressed on Hakimi and moved >=4.5px,
                // start Win32 drag immediately even if unactivated WebView2 dropped DOM pointermove.
                // UIPI-safe: if GetAsyncKeyState returns 0 (e.g., elevated/tray foreground window), keep
                // _dragArmed alive for DOM pointermove->dragStart instead of cancelling immediately.
                if (_dragArmed && !_nativeDragging)
                {
                    SetWinIgnoresMouse(false);
                    bool armDownNow = IsLeftButtonDown();
                    if (armDownNow)
                    {
                        _dragArmSawNativeBtnDown = true;
                        double armDx = m.X - _dragArmMouseX;
                        double armDy = m.Y - _dragArmMouseY;
                        double threshPx = Math.Max(4.0, 4.5 * scale);
                        if (Math.Sqrt(armDx * armDx + armDy * armDy) >= threshPx)
                        {
                            BeginNativeDrag(m, scale, _dragArmHasGrab, _dragArmGrabX, _dragArmGrabY, _dragArmHasGrabTop, _dragArmGrabTop, true);
                        }
                        else
                        {
                            return;
                        }
                    }
                    else if (_dragArmSawNativeBtnDown)
                    {
                        _dragArmed = false;
                        _dragArmSawNativeBtnDown = false;
                    }
                    else if (NowMs() - _dragArmAtMs > 6000)
                    {
                        _dragArmed = false;
                    }
                    else
                    {
                        return;
                    }
                }

                if (!_nativeDragging && !_nativeStrolling && !_landCoastActive && !_sideDockAnimActive)
                {
                    if (_isOrbMode)
                    {
                        double oxRel = (m.X - f.Left) / scale - (ORB_SIZE * 0.5);
                        double oyRel = (m.Y - f.Top) / scale - (ORB_SIZE * 0.5);
                        bool onOrb = (oxRel * oxRel + oyRel * oyRel) <= (22.0 * 22.0);
                        if (!onOrb && !_lastIgnoresMouse && IsLeftButtonDown()) return;
                        SetWinIgnoresMouse(!onOrb);
                        return;
                    }
                    if (_wandActive)
                    {
                        long nowWandMs = NowMs();
                        if (nowWandMs - _lastWandTickMs < 16) return;
                        _lastWandTickMs = nowWandMs;
                        double wx = (m.X - f.Left) / scale;
                        double wy = (m.Y - f.Top) / scale;
                        double logW = f.Width / scale;
                        double logH = f.Height / scale;
                        bool wIn = wx >= 0 && wx <= logW && wy >= 0 && wy <= logH;
                        bool wNear = wx >= -160 && wx <= logW + 160 && wy >= -90 && wy <= logH + 90;
                        SetWinIgnoresMouse(!wIn);
                        if (wIn != _lastWandSentInside ||
                            wNear != _lastWandSentNear ||
                            (wNear && (Math.Abs(wx - _lastWandSentX) >= 1 || Math.Abs(wy - _lastWandSentY) >= 1)))
                        {
                            _lastWandSentX = wx;
                            _lastWandSentY = wy;
                            _lastWandSentInside = wIn;
                            _lastWandSentNear = wNear;
                            EvalPetJs(
                                "window.__petWandMove && window.__petWandMove(" +
                                wx.ToString("F1", CultureInfo.InvariantCulture) + "," +
                                wy.ToString("F1", CultureInfo.InvariantCulture) + "," +
                                (wIn ? "true" : "false") + "," +
                                (wNear ? "true" : "false") + ");"
                            );
                        }
                        return;
                    }
                    long nowIdleMs = NowMs();
                    if (nowIdleMs - _lastIdleHitCheckMs < 18) return;
                    _lastIdleHitCheckMs = nowIdleMs;
                    if (!_lastIgnoresMouse && IsLeftButtonDown()) return;
                }

                if (_nativeDragging)
                {
                    SetWinIgnoresMouse(false);
                    bool nativeBtnDown = IsLeftButtonDown();
                    if (nativeBtnDown)
                    {
                        _dragSawNativeBtnDown = true;
                    }
                    else if (_dragSawNativeBtnDown)
                    {
                        // Genuine release: Win32 button was observed down during this drag and now went up.
                        // When UIPI / elevated foreground / virtual input causes GetAsyncKeyState to stay 0,
                        // keep dragging smoothly via GetCursorPos until DOM pointerup sends dragRelease!
                        FinishNativeDrag();
                        return;
                    }
                    long nowMs = NowMs();
                    double dtDrag = _dragLastTickMs > 0 ? Math.Min(0.04, Math.Max(0.006, (nowMs - _dragLastTickMs) / 1000.0)) : 0.008;
                    _dragLastTickMs = nowMs;
                    double normScale = 0.008 / dtDrag;
                    double dxCss = Math.Max(-26.0, Math.Min(26.0, ((m.X - _dragLastMX) / scale) * normScale));
                    double dyCss = Math.Max(-26.0, Math.Min(26.0, ((m.Y - _dragLastMY) / scale) * normScale));
                    _dragLastMX = m.X;
                    _dragLastMY = m.Y;
                    _dragVelX = _dragVelX * 0.60 + dxCss * 0.40;
                    _dragVelY = _dragVelY * 0.60 + dyCss * 0.40;
                    if (Math.Abs(_dragVelX) < 0.04) _dragVelX = 0;
                    if (Math.Abs(_dragVelY) < 0.04) _dragVelY = 0;

                    RECT candWa = Native.GetWorkAreaForPoint(m);
                    int margin16 = ScalePx(16, scale);
                    bool sameWa = _hasDragActiveWa && candWa.Left == _dragActiveWa.Left && candWa.Top == _dragActiveWa.Top;
                    bool deepInCand = m.X >= candWa.Left + margin16 && m.X <= candWa.Right - margin16 && m.Y >= candWa.Top + margin16 && m.Y <= candWa.Bottom - margin16;
                    RECT curWa = (!_hasDragActiveWa || sameWa || deepInCand) ? candWa : _dragActiveWa;
                    _dragActiveWa = curWa;
                    _hasDragActiveWa = true;

                    int orbPad = ScalePx(14, scale);
                    int padX = _isOrbMode ? orbPad : (int)Math.Round(f.Width * 0.14);
                    int minX = curWa.Left - padX;
                    int maxX = curWa.Right - f.Width + padX;
                    int minY = _isOrbMode ? (curWa.Top - orbPad) : (curWa.Top - ScalePx(10, scale));
                    int maxY = _isOrbMode ? (curWa.Bottom - f.Height + orbPad) : (curWa.Bottom - f.Height + ScalePx(10, scale));
                    // Confine the full-size pet to the Antigravity window while it is IDE-bound, compensated for
                    // transparent stage margins, with live magnetic detent when dragging near the left/right edge.
                    int rawNx = Math.Max(minX, Math.Min(maxX, _dragWinStartX + (m.X - _dragMouseStartX)));
                    int rawNy = Math.Max(minY, Math.Min(maxY, _dragWinStartY + (m.Y - _dragMouseStartY)));
                    if (!_isOrbMode && _boundToAgy && _hasLastAgyRect)
                    {
                        GetIdePetBounds(_lastAgyRect, curWa, f.Width, f.Height, scale, out minX, out maxX, out minY, out maxY);
                        rawNx = Math.Max(minX, Math.Min(maxX, _dragWinStartX + (m.X - _dragMouseStartX)));
                        rawNy = Math.Max(minY, Math.Min(maxY, _dragWinStartY + (m.Y - _dragMouseStartY)));
                        int snapInPx = ScalePx(44, scale);
                        int breakOutPx = ScalePx(64, scale);
                        int dLeft = Math.Abs(rawNx - minX);
                        int dRight = Math.Abs(rawNx - maxX);
                        if (_dragMagnetEdge == "left")
                        {
                            if (dLeft > breakOutPx) _dragMagnetEdge = "";
                            else rawNx = minX;
                        }
                        else if (_dragMagnetEdge == "right")
                        {
                            if (dRight > breakOutPx) _dragMagnetEdge = "";
                            else rawNx = maxX;
                        }
                        else
                        {
                            if (dLeft <= snapInPx && dLeft <= dRight) { _dragMagnetEdge = "left"; rawNx = minX; }
                            else if (dRight <= snapInPx) { _dragMagnetEdge = "right"; rawNx = maxX; }
                        }
                    }
                    int nx = rawNx;
                    int ny = rawNy;
                    if (nx != f.Left || ny != f.Top)
                    {
                        MovePetWindowOrigin(nx, ny);
                        if (_isOrbMode) { _savedOrbX = nx; _savedOrbY = ny; _hasSavedOrbPos = true; }
                        else { _savedFullX = nx; _savedFullY = ny; }
                        _strollSubX = nx; _strollSubY = ny; _hasStrollSub = true;
                        if (_isPanelOpen) PositionPanelNearPet();
                    }
                    if (_isOrbMode) return;
                    if (_hasDragSnapZone && !_isOrbMode)
                    {
                        int padH = ScalePx(36, scale);
                        int padTop = ScalePx(118, scale);
                        int padBot = ScalePx(36, scale);
                        int petCx = nx + f.Width / 2;
                        int petCy = ny + (int)(f.Height * 0.62);
                        bool curIn = m.X >= _dragSnapZone.Left - padH && m.X <= _dragSnapZone.Right + padH && m.Y >= _dragSnapZone.Top - padTop && m.Y <= _dragSnapZone.Bottom + padBot;
                        bool petIn = petCx >= _dragSnapZone.Left - padH && petCx <= _dragSnapZone.Right + padH && petCy >= _dragSnapZone.Top - ScalePx(96, scale) && petCy <= _dragSnapZone.Bottom + padBot;
                        bool inSnap = curIn || petIn;
                        int nextPct = Math.Max(6, Math.Min(94, (int)Math.Round(((double)(m.X - _dragSnapZone.Left) / Math.Max(80, _dragSnapZone.Width)) * 100.0)));
                        if (inSnap != _dragNearComposer)
                        {
                            _dragNearComposer = inSnap;
                            _dragSnapRelPct = nextPct;
                            _dragSnapLastSentPct = nextPct;
                            _dragSnapLastSentAt = nowMs;
                            EvalPetJs("window.__petSetSnapPreview && window.__petSetSnapPreview(" + (inSnap ? "true" : "false") + ");");
                            PostCompanion("/api/composer-snap-hover", "{\"active\":" + (inSnap ? "true" : "false") + ",\"relPct\":" + nextPct.ToString(CultureInfo.InvariantCulture) + "}");
                        }
                        else if (inSnap && Math.Abs(nextPct - _dragSnapLastSentPct) >= 4 && nowMs - _dragSnapLastSentAt >= 65)
                        {
                            _dragSnapRelPct = nextPct;
                            _dragSnapLastSentPct = nextPct;
                            _dragSnapLastSentAt = nowMs;
                            PostCompanion("/api/composer-snap-hover", "{\"active\":true,\"relPct\":" + nextPct.ToString(CultureInfo.InvariantCulture) + "}");
                        }
                    }
                    bool movingTilt = Math.Abs(_dragVelX) >= 0.14 || Math.Abs(_dragVelY) >= 0.14;
                    if (movingTilt && nowMs - _dragLastTiltSentAt >= 16)
                    {
                        _dragLastTiltSentAt = nowMs;
                        _dragTiltZeroSent = false;
                        EvalPetJs(
                            "window.__petDragTilt && window.__petDragTilt(" +
                            _dragVelX.ToString("F2", CultureInfo.InvariantCulture) + "," +
                            _dragVelY.ToString("F2", CultureInfo.InvariantCulture) + ");"
                        );
                    }
                    else if (!movingTilt && !_dragTiltZeroSent && nowMs - _dragLastTiltSentAt >= 16)
                    {
                        _dragLastTiltSentAt = nowMs;
                        _dragTiltZeroSent = true;
                        EvalPetJs("window.__petDragTilt && window.__petDragTilt(0,0);");
                    }
                    if (Math.Abs(dxCss) >= 5.0)
                    {
                        int curDir = dxCss > 0 ? 1 : -1;
                        if (nowMs - _dragShakeAt > 1500)
                        {
                            _dragShakeFlips = 0;
                            _dragShakeAt = nowMs;
                        }
                        if (_dragShakeDir != 0 && curDir != _dragShakeDir)
                        {
                            _dragShakeFlips += 1;
                            if (_dragShakeFlips >= 5 && !_dragDizzySent)
                            {
                                _dragDizzySent = true;
                                EvalPetJs("window.__petOnShakeDizzy && window.__petOnShakeDizzy();");
                            }
                        }
                        _dragShakeDir = curDir;
                    }
                    if (nowMs - _lastEdgeNotifyAt > 2200)
                    {
                        string edgeHit = "";
                        if (ny <= minY + ScalePx(4, scale)) edgeHit = "top";
                        else if (nx <= minX + ScalePx(6, scale)) edgeHit = "left";
                        else if (nx >= maxX - ScalePx(6, scale)) edgeHit = "right";
                        if (edgeHit.Length > 0)
                        {
                            _lastEdgeNotifyAt = nowMs;
                            EvalPetJs("window.__petOnEdge && window.__petOnEdge('" + edgeHit + "');");
                        }
                    }
                    return;
                }

                if (_landCoastActive && !_nativeDragging && !_isOrbMode)
                {
                    long nowCoast = NowMs();
                    double dtCoast = _landCoastLastMs > 0 ? Math.Min(0.04, Math.Max(0.004, (nowCoast - _landCoastLastMs) / 1000.0)) : 0.008;
                    _landCoastLastMs = nowCoast;
                    if (nowCoast >= _landCoastUntil || Math.Abs(_landCoastVx) < 0.18)
                    {
                        _landCoastActive = false;
                        _landCoastVx = 0;
                        _hasLandCoastWa = false;
                    }
                    else
                    {
                        RECT coastWa = _hasLandCoastWa ? _landCoastWa : Native.GetWorkAreaForWindow(_petWin.Handle);
                        int padCX = (int)Math.Round(f.Width * 0.14);
                        int minCX = coastWa.Left - padCX;
                        int maxCX = coastWa.Right - f.Width + padCX;
                        if (_boundToAgy && _hasLastAgyRect)
                        {
                            int unusedMinY, unusedMaxY;
                            GetIdePetBounds(_lastAgyRect, Native.GetWorkAreaForWindow(_petWin.Handle), f.Width, f.Height, scale, out minCX, out maxCX, out unusedMinY, out unusedMaxY);
                        }
                        double stepScale = dtCoast / 0.008;
                        double rawCx = _landCoastSubX + _landCoastVx * scale * stepScale;
                        if (rawCx <= minCX || rawCx >= maxCX)
                        {
                            rawCx = Math.Max(minCX, Math.Min(maxCX, rawCx));
                            _landCoastVx = 0;
                        }
                        _landCoastSubX = rawCx;
                        _landCoastVx *= Math.Exp(-dtCoast * 18.0);
                        int cnx = (int)Math.Round(_landCoastSubX);
                        if (cnx != f.Left)
                        {
                            MovePetWindowOrigin(cnx, f.Top);
                            _savedFullX = cnx; _savedFullY = f.Top;
                            _strollSubX = cnx; _strollSubY = f.Top; _hasStrollSub = true;
                            if (_isPanelOpen) PositionPanelNearPet();
                        }
                    }
                }

                // Smooth IDE side-edge tuck & hover peek animation when side-docked
                if (!_nativeDragging && !_isOrbMode && _boundToAgy && _hasLastAgyRect && !string.IsNullOrEmpty(_sideDockEdge))
                {
                    RECT curWaD = Native.GetWorkAreaForWindow(_petWin.Handle);
                    int dMinX, dMaxX, dMinY, dMaxY;
                    GetIdePetBounds(_lastAgyRect, curWaD, f.Width, f.Height, scale, out dMinX, out dMaxX, out dMinY, out dMaxY);
                    int bodyTop = f.Top + ScalePx(36, scale);
                    int bodyBot = f.Bottom - ScalePx(18, scale);
                    int edgePad = ScalePx(22, scale);
                    int visibleInset = (int)Math.Round(f.Width * 0.22);
                    bool hoverOnPeek = m.Y >= bodyTop && m.Y <= bodyBot && (
                        (_sideDockEdge == "left" && m.X >= _lastAgyRect.Left - edgePad && m.X <= f.Right - visibleInset) ||
                        (_sideDockEdge == "right" && m.X <= _lastAgyRect.Right + edgePad && m.X >= f.Left + visibleInset)
                    );
                    bool wantPeek = hoverOnPeek || (_sideDockPeeking && _wasInsideWin && !_lastIgnoresMouse) || _isPanelOpen || _wandActive || (!_lastIgnoresMouse && IsLeftButtonDown());
                    long nowDock = NowMs();
                    if (wantPeek)
                    {
                        _sideDockLastHoverMs = nowDock;
                        if (!_sideDockPeeking)
                        {
                            _sideDockPeeking = true;
                            _sideDockAnimX = f.Left;
                            _sideDockAnimActive = true;
                            _sideDockLastTickMs = nowDock;
                        }
                    }
                    else if (_sideDockPeeking && (nowDock - _sideDockLastHoverMs) >= 420)
                    {
                        _sideDockPeeking = false;
                        _sideDockAnimX = f.Left;
                        _sideDockAnimActive = true;
                        _sideDockLastTickMs = nowDock;
                    }

                    int targetDockX = GetSideDockTargetX(_sideDockEdge, _sideDockPeeking, dMinX, dMaxX, f.Width);
                    int clampedDockY = Math.Max(dMinY, Math.Min(dMaxY, f.Top));
                    if (_sideDockAnimActive || Math.Abs(f.Left - targetDockX) >= 1 || clampedDockY != f.Top)
                    {
                        double dtDock = _sideDockLastTickMs > 0
                            ? Math.Min(0.05, Math.Max(0.004, (nowDock - _sideDockLastTickMs) / 1000.0))
                            : 0.008;
                        _sideDockLastTickMs = nowDock;
                        if (!_sideDockAnimActive) _sideDockAnimX = f.Left;
                        double alpha = 1.0 - Math.Exp(-dtDock * 18.0);
                        _sideDockAnimX += (targetDockX - _sideDockAnimX) * alpha;
                        int nextDockX = (int)Math.Round(_sideDockAnimX);
                        if (Math.Abs(targetDockX - _sideDockAnimX) <= 0.8)
                        {
                            nextDockX = targetDockX;
                            _sideDockAnimX = targetDockX;
                            _sideDockAnimActive = false;
                        }
                        if (nextDockX != f.Left || clampedDockY != f.Top)
                        {
                            MovePetWindowOrigin(nextDockX, clampedDockY);
                            _savedFullX = nextDockX;
                            _savedFullY = clampedDockY;
                            _strollSubX = nextDockX;
                            _strollSubY = clampedDockY;
                            _hasStrollSub = true;
                            if (_isPanelOpen) PositionPanelNearPet();
                        }
                    }
                }

                // 120Hz frame-rate-independent 2D native stroll with 4-border bounce
                if (_nativeStrolling && !_isOrbMode && string.IsNullOrEmpty(_sideDockEdge))
                {
                    long nowStroll = NowMs();
                    double dtSec = _lastStrollTickMs > 0
                        ? Math.Min(0.05, Math.Max(0.0, (nowStroll - _lastStrollTickMs) / 1000.0))
                        : 0.008;
                    _lastStrollTickMs = nowStroll;
                    if (dtSec > 0)
                    {
                        RECT curWaS = Native.GetWorkAreaForWindow(_petWin.Handle);
                        bool useAgy = _boundToAgy && _lastAgyRunning && _hasLastAgyRect &&
                            f.Right > _lastAgyRect.Left && f.Left < _lastAgyRect.Right &&
                            f.Bottom > _lastAgyRect.Top && f.Top < _lastAgyRect.Bottom;
                        int pad12 = ScalePx(12, scale);
                        int minXS, maxXS, minYS, maxYS;
                        if (useAgy)
                        {
                            GetIdePetBounds(_lastAgyRect, curWaS, f.Width, f.Height, scale, out minXS, out maxXS, out minYS, out maxYS);
                        }
                        else
                        {
                            minXS = curWaS.Left + pad12;
                            maxXS = curWaS.Right - f.Width - pad12;
                            minYS = curWaS.Top + pad12;
                            maxYS = curWaS.Bottom - f.Height - pad12;
                        }
                        if (maxXS < minXS) maxXS = minXS;
                        if (maxYS < minYS) maxYS = minYS;

                        if (!_hasStrollSub || Math.Abs(_strollSubX - f.Left) > 3) _strollSubX = f.Left;
                        if (!_hasStrollSub || Math.Abs(_strollSubY - f.Top) > 3) _strollSubY = f.Top;
                        _hasStrollSub = true;

                        double sdx = _nativeStrollVx * scale * dtSec;
                        double sdy = _nativeStrollVy * scale * dtSec; // pet-window vy is already screen top-down
                        double rawX = _strollSubX + sdx;
                        double rawY = _strollSubY + sdy;
                        string hitH = "";
                        string hitV = "";
                        if (sdx < 0 && rawX <= minXS) { rawX = minXS; hitH = "left"; }
                        else if (sdx > 0 && rawX >= maxXS) { rawX = maxXS; hitH = "right"; }
                        if (sdy < 0 && rawY <= minYS) { rawY = minYS; hitV = "top"; }
                        else if (sdy > 0 && rawY >= maxYS) { rawY = maxYS; hitV = "bottom"; }

                        _strollSubX = rawX;
                        _strollSubY = rawY;
                        int snx = (int)Math.Round(rawX);
                        int sny = (int)Math.Round(rawY);
                        if (snx != f.Left || sny != f.Top)
                        {
                            MovePetWindowOrigin(snx, sny);
                            _savedFullX = snx; _savedFullY = sny;
                            if (_isPanelOpen) PositionPanelNearPet();
                        }
                        string hitSide = (hitH.Length > 0 && hitV.Length > 0) ? (hitH + "-" + hitV) : (hitH.Length > 0 ? hitH : hitV);
                        if (hitSide.Length > 0)
                        {
                            _nativeStrolling = false;
                            _nativeStrollVx = 0;
                            _nativeStrollVy = 0;
                            EvalPetJs("window.__petOnBoundary && window.__petOnBoundary('" + hitSide + "');");
                        }
                    }
                }

                // Pixel-exact transparent margin click-through
                if (_dragArmed || (!_lastIgnoresMouse && IsLeftButtonDown())) return;
                if (_nativeStrolling)
                {
                    if (_wandActive) { SetWinIgnoresMouse(false); return; }
                }
                bool inWin = m.X >= f.Left && m.X < f.Right && m.Y >= f.Top && m.Y < f.Bottom;
                if (!inWin)
                {
                    SetWinIgnoresMouse(true);
                    if (_wasInsideWin)
                    {
                        _wasInsideWin = false;
                        _probeHitPending = false;
                        EvalPetJs("window.__petNativeLeave && window.__petNativeLeave();");
                    }
                    return;
                }

                double relTopX = (m.X - f.Left) / scale;
                double relTopY = (m.Y - f.Top) / scale;
                bool syncFirstEntry = !_wasInsideWin;
                _wasInsideWin = true;
                bool syncHit = CheckSyncAlphaMask(relTopX, relTopY, f.Width / scale, f.Height / scale);
                if (syncFirstEntry)
                {
                    SetWinIgnoresMouse(!syncHit);
                }
                else if (_lastIgnoresMouse && syncHit)
                {
                    // Instant 0ms synchronous wake-up when cursor moves from transparent margin onto Hakimi's opaque body
                    SetWinIgnoresMouse(false);
                }
                long nowProbeMs = NowMs();
                if (_probeHitPending && nowProbeMs - _probeHitLastSent > 320)
                {
                    _probeHitPending = false;
                }
                if (!_probeHitPending && nowProbeMs - _probeHitLastAt >= 18 && _petWv != null)
                {
                    _probeHitLastAt = nowProbeMs;
                    _probeHitLastSent = nowProbeMs;
                    _probeHitPending = true;
                    try
                    {
                        _petWv.ExecuteScript(
                            "window.__petNativeProbe ? window.__petNativeProbe(" +
                            relTopX.ToString("F1", CultureInfo.InvariantCulture) + "," +
                            relTopY.ToString("F1", CultureInfo.InvariantCulture) + ") : -1",
                            _probeExecHandler
                        );
                    }
                    catch
                    {
                        _probeHitPending = false;
                    }
                }
            }
            catch { }
        }

        private bool FindAntigravityMainWindow(out IntPtr bestHwnd, out RECT bestRect, out HashSet<uint> agyPids)
        {
            bestHwnd = IntPtr.Zero;
            bestRect = new RECT();
            agyPids = new HashSet<uint>();
            try
            {
                var procs = Process.GetProcessesByName("Antigravity");
                foreach (var p in procs)
                {
                    try { agyPids.Add((uint)p.Id); } catch { }
                    finally { try { p.Dispose(); } catch { } }
                }
            }
            catch { }
            if (agyPids.Count == 0) return false;

            IntPtr foundHwnd = IntPtr.Zero;
            RECT foundRect = new RECT();
            long bestArea = 0;
            HashSet<uint> pidsLocal = agyPids;

            Native.EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
            {
                try
                {
                    if (!Native.IsWindowVisible(hWnd) || Native.IsIconic(hWnd)) return true;
                    if (Native.GetWindow(hWnd, Native.GW_OWNER) != IntPtr.Zero) return true;
                    uint pid;
                    Native.GetWindowThreadProcessId(hWnd, out pid);
                    if (!pidsLocal.Contains(pid)) return true;
                    RECT r;
                    if (Native.DwmGetWindowAttribute(hWnd, Native.DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT))) != 0)
                    {
                        if (!Native.GetWindowRect(hWnd, out r)) return true;
                    }
                    if (r.Width < 360 || r.Height < 260) return true;
                    long area = (long)r.Width * r.Height;
                    if (area > bestArea)
                    {
                        bestArea = area;
                        foundHwnd = hWnd;
                        foundRect = r;
                    }
                }
                catch { }
                return true;
            }, IntPtr.Zero);

            bestHwnd = foundHwnd;
            bestRect = foundRect;
            return foundHwnd != IntPtr.Zero;
        }

        private void PositionPanelNearPet()
        {
            if (!_petWin.IsHandleCreated || !_panelWin.IsHandleCreated) return;
            RECT cur;
            if (!Native.GetWindowRect(_petWin.Handle, out cur)) return;
            double scale = Native.GetDpiScale(_petWin.Handle);
            int pW = ScalePx(PANEL_W, scale);
            int pH = ScalePx(PANEL_H, scale);
            int pad8 = ScalePx(8, scale);
            int padX = ScalePx(PANEL_PAD_X, scale);
            int padT = ScalePx(PANEL_PAD_T, scale);
            int padB = ScalePx(PANEL_PAD_B, scale);
            RECT wa = Native.GetWorkAreaForWindow(_petWin.Handle);

            int px = (int)Math.Round(cur.Left + (cur.Width - pW) / 2.0);
            int py = cur.Top - pH + padB; // Above pet

            if (px + pW - padX > wa.Right - pad8) px = wa.Right - pad8 - (pW - padX);
            if (px + padX < wa.Left + pad8) px = wa.Left + pad8 - padX;

            // Flip below pet if not enough room above (pet itself never jumps)
            if (py + padT < wa.Top + pad8)
            {
                int belowY = cur.Bottom - padT;
                if (belowY + pH - padB <= wa.Bottom - pad8) py = belowY;
                else py = wa.Top + pad8 - padT;
            }
            SetPanelWindowPhysicalRect(px, py, pW, pH);
        }

        private void SetPanelOpenState(bool open)
        {
            bool next = _isOrbMode ? false : open;
            _isPanelOpen = next;
            PostCompanion("/api/panel-state", "{\"open\":" + (next ? "true" : "false") + "}");
            if (_isPanelOpen) ShowPanelWindow();
            else HidePanelWindow();
        }

        private void DockToAntigravity()
        {
            IntPtr agyHwnd = IntPtr.Zero;
            RECT agyRect = new RECT();
            HashSet<uint> agyPids = null;
            bool hasAgy = _boundToAgy && FindAntigravityMainWindow(out agyHwnd, out agyRect, out agyPids);
            double scale = Native.GetDpiScale(_petWin.Handle);
            int logW, logH;
            GetCurrentPetLogicalDims(out logW, out logH);
            int physW = ScalePx(logW, scale);
            int physH = ScalePx(logH, scale);
            int tx, ty;
            if (_boundToAgy && hasAgy)
            {
                tx = agyRect.Right - physW - ScalePx(6, scale);
                ty = agyRect.Bottom - physH - ScalePx(30, scale);
                _lastAgyRect = agyRect;
                _hasLastAgyRect = true;
            }
            else
            {
                RECT wa = Native.GetWorkAreaForWindow(_petWin.Handle);
                tx = wa.Right - physW - ScalePx(8, scale);
                ty = wa.Bottom - physH - ScalePx(34, scale);
            }
            if (!_isOrbMode) { _savedFullX = tx; _savedFullY = ty; }
            if (_hasSavedOrbPos)
            {
                _hasSavedOrbPos = false;
                PostCompanion("/api/pet-prefs", "{\"orbPosWin\":null}");
            }
            SetPetWindowPhysicalRect(tx, ty, physW, physH);
            if (_isPanelOpen) PositionPanelNearPet();
        }

        private void EnterOrbMode()
        {
            ClearSideDock();
            _nativeStrolling = false;
            _nativeStrollVx = 0;
            _nativeStrollVy = 0;
            if (_isPanelOpen) SetPanelOpenState(false);
            if (!_isOrbMode)
            {
                RECT cur;
                if (Native.GetWindowRect(_petWin.Handle, out cur))
                {
                    _savedFullX = cur.Left;
                    _savedFullY = cur.Top;
                    double scale = Native.GetDpiScale(_petWin.Handle);
                    int orbPhys = ScalePx(ORB_SIZE, scale);
                    int orbPad = ScalePx(14, scale);
                    int ox, oy;
                    if (_hasSavedOrbPos)
                    {
                        RECT owa = Native.GetWorkAreaForPoint(new POINT { X = _savedOrbX + orbPhys / 2, Y = _savedOrbY + orbPhys / 2 });
                        ox = Math.Max(owa.Left - orbPad, Math.Min(owa.Right - orbPhys + orbPad, _savedOrbX));
                        oy = Math.Max(owa.Top - orbPad, Math.Min(owa.Bottom - orbPhys + orbPad, _savedOrbY));
                    }
                    else
                    {
                        ox = _savedFullX + cur.Width - orbPhys + ScalePx(4, scale);
                        oy = _savedFullY + cur.Height - orbPhys + ScalePx(4, scale);
                    }
                    _isOrbMode = true;
                    SetPetWindowPhysicalRect(ox, oy, orbPhys, orbPhys);
                }
                else
                {
                    _isOrbMode = true;
                }
            }
            SetWinIgnoresMouse(false);
            ShowPetWindowNoActivate();
        }

        private void ExitOrbMode()
        {
            if (!_isOrbMode) return;
            _isOrbMode = false;
            double scale = Native.GetDpiScale(_petWin.Handle);
            int logW, logH;
            CalcPetLogicalDims(_savedSizeH, out logW, out logH);
            SetPetWindowPhysicalRect(_savedFullX, _savedFullY, ScalePx(logW, scale), ScalePx(logH, scale));
        }

        private void PostCompanionSync(string pathname, string jsonBody, int timeoutMs)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + _port + pathname);
                req.Proxy = null;
                req.Method = "POST";
                req.ContentType = "application/json";
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                byte[] data = Encoding.UTF8.GetBytes(jsonBody ?? "{}");
                req.ContentLength = data.Length;
                using (var s = req.GetRequestStream()) s.Write(data, 0, data.Length);
                using (var resp = req.GetResponse()) { }
            }
            catch { }
        }

        private void QuitPetFromUser()
        {
            if (_userQuitRequested) return;
            _userQuitRequested = true;
            _petEnabledOverall = false;
            _isPetVisible = false;
            try
            {
                if (_isPanelOpen) SetPanelOpenState(false);
                HidePanelWindow();
                HidePetWindow();
                if (_trayIcon != null) _trayIcon.Visible = false;
            }
            catch { }
            Log("User requested pet quit; syncing visible=false to companion.");
            PostCompanionSync("/api/pet-toggle", "{\"visible\":false}", 900);
            Environment.ExitCode = 0;
            ExitThread();
        }

        private void PostCompanion(string pathname, string jsonBody)
        {
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + _port + pathname);
                    req.Proxy = null;
                    req.Method = "POST";
                    req.ContentType = "application/json";
                    req.Timeout = 2500;
                    byte[] data = Encoding.UTF8.GetBytes(jsonBody ?? "{}");
                    req.ContentLength = data.Length;
                    using (var s = req.GetRequestStream()) s.Write(data, 0, data.Length);
                    using (var resp = req.GetResponse()) { }
                }
                catch { }
            });
        }

        private void TriggerEntrance(string reason)
        {
            string safe = (reason ?? "launch").Replace("\"", "");
            PostCompanion("/api/pet-entrance", "{\"reason\":\"" + safe + "\"}");
        }

        private void SyncPrefsFileVisibility()
        {
            try
            {
                string prefsPath = Path.Combine(_baseDir, "prefs.json");
                if (!File.Exists(prefsPath)) return;
                DateTime mtime = File.GetLastWriteTimeUtc(prefsPath);
                if (mtime <= _lastPrefsWriteUtc) return;
                _lastPrefsWriteUtc = mtime;
                string raw = File.ReadAllText(prefsPath, Encoding.UTF8);
                var obj = _json.DeserializeObject(raw) as Dictionary<string, object>;
                if (obj == null) return;
                object v;
                if (obj.TryGetValue("language", out v) && v is string && !string.IsNullOrEmpty((string)v))
                {
                    _lang = (string)v;
                }
                if (obj.TryGetValue("bgEnabled", out v) && v is bool)
                {
                    _bgEnabled = (bool)v;
                }
                if (obj.TryGetValue("boundToAgy", out v) && v is bool)
                {
                    _boundToAgy = (bool)v;
                }
                if (obj.TryGetValue("petDockMode", out v) && v is string)
                {
                    string dm = (string)v;
                    _petDockMode = string.Equals(dm, "composer", StringComparison.OrdinalIgnoreCase) ? "composer" : "desktop";
                }
                if (obj.TryGetValue("language", out v) && v is string && !string.IsNullOrEmpty((string)v))
                {
                    _lang = (string)v;
                }
                if (obj.TryGetValue("bgEnabled", out v) && v is bool)
                {
                    _bgEnabled = (bool)v;
                }
                if (obj.TryGetValue("petVisible", out v) && v is bool)
                {
                    _petEnabledOverall = (bool)v;
                }
                bool nextFloat = _petEnabledOverall && !string.Equals(_petDockMode, "composer", StringComparison.OrdinalIgnoreCase);
                object popObj;
                if (nextFloat && obj.TryGetValue("popOutAt", out popObj) && popObj is Dictionary<string, object>)
                {
                    var pop = (Dictionary<string, object>)popObj;
                    long popTs = 0;
                    object tsObj;
                    if (pop.TryGetValue("ts", out tsObj) && tsObj != null)
                    {
                        try { popTs = Convert.ToInt64(tsObj, CultureInfo.InvariantCulture); } catch { }
                    }
                    long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    if (popTs > _lastPopOutTs && (nowMs - popTs) < 5000)
                    {
                        _lastPopOutTs = popTs;
                        _composerSnapCooldownUntil = NowMs() + 1400;
                        object atCurObj;
                        if (pop.TryGetValue("atCursor", out atCurObj) && atCurObj is bool && (bool)atCurObj && _petWin != null)
                        {
                            Point ml = Cursor.Position;
                            int nx = ml.X - _petWin.Width / 2;
                            int ny = ml.Y - _petWin.Height / 2;
                            Rectangle wa = Screen.FromPoint(ml).WorkingArea;
                            nx = Math.Max(wa.Left, Math.Min(wa.Right - _petWin.Width, nx));
                            ny = Math.Max(wa.Top, Math.Min(wa.Bottom - _petWin.Height, ny));
                            _petWin.Location = new Point(nx, ny);
                            _savedFullX = nx;
                            _savedFullY = ny;
                        }
                        ApplyVisibility(true, false, true);
                        object openPanelObj;
                        if (pop.TryGetValue("openPanel", out openPanelObj) && openPanelObj is bool && (bool)openPanelObj)
                        {
                            SetPanelOpenState(true);
                        }
                        UpdateTrayMenuText();
                        return;
                    }
                }
                if (nextFloat != _isPetVisible)
                {
                    ApplyVisibility(nextFloat, false, nextFloat);
                }
                UpdateTrayMenuText();
            }
            catch { }
        }

        private void ApplyVisibility(bool visible, bool useOrb, bool playEntrance)
        {
            bool wasVisible = _isPetVisible;
            bool wasOrb = _isOrbMode;
            _isPetVisible = visible;
            if (_isPetVisible)
            {
                ExitOrbMode();
                _probeHitPending = false;
                _probeHitLastAt = 0;
                _wasInsideWin = false;
                ShowPetWindowNoActivate();
                if (playEntrance && (!wasVisible || wasOrb)) TriggerEntrance("summon");
            }
            else if (useOrb)
            {
                EnterOrbMode();
            }
            else
            {
                _dragArmed = false;
                _dragArmSawNativeBtnDown = false;
                _nativeDragging = false;
                _dragSawNativeBtnDown = false;
                _nativeStrolling = false;
                _nativeStrollVx = 0;
                _nativeStrollVy = 0;
                if (_isPanelOpen) SetPanelOpenState(false);
                ExitOrbMode();
                HidePetWindow();
            }
            UpdateTrayMenuText();
        }

        private void CheckCompanionLiveness()
        {
            if (_companionPid <= 0) return;
            long now = NowMs();
            if (now - _lastHealthCheckMs < 3500 || _healthProbeInFlight) return;
            _lastHealthCheckMs = now;
            bool parentAlive = false;
            try
            {
                using (var p = Process.GetProcessById(_companionPid))
                {
                    parentAlive = !p.HasExited;
                }
            }
            catch { parentAlive = false; }
            if (parentAlive)
            {
                _healthFailCount = 0;
                return;
            }
            // Parent PID exited: verify if another companion instance is serving /health before quitting
            _healthProbeInFlight = true;
            ThreadPool.QueueUserWorkItem(delegate
            {
                bool ok = false;
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + _port + "/health");
                    req.Proxy = null;
                    req.Timeout = 1500;
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    {
                        ok = ((int)resp.StatusCode == 200);
                    }
                }
                catch { ok = false; }
                _healthProbeInFlight = false;
                if (ok) { _healthFailCount = 0; return; }
                _healthFailCount++;
                if (_healthFailCount >= 3)
                {
                    Log("Companion unreachable after parent exit; shutting down cleanly.");
                    _companionShutdown = true;
                    Environment.ExitCode = 9;
                    try { _petWin.BeginInvoke((Action)delegate { ExitThread(); }); } catch { }
                }
            });
        }

        private void CheckAntigravityCdpAndNotify()
        {
            long now = NowMs();
            if (now - _lastCdpProbeMs < 3500 || _cdpProbeInFlight) return;
            _lastCdpProbeMs = now;

            IntPtr agyHwnd;
            RECT agyRect;
            HashSet<uint> agyPids;
            bool hasAgyWin = FindAntigravityMainWindow(out agyHwnd, out agyRect, out agyPids);
            if (!hasAgyWin && (agyPids == null || agyPids.Count == 0))
            {
                _noCdpFirstSeenMs = 0;
                _lastNotifiedNoCdpHwnd = IntPtr.Zero;
            }

            _cdpProbeInFlight = true;
            IntPtr capturedHwnd = agyHwnd;
            bool capturedHasWin = hasAgyWin;
            ThreadPool.QueueUserWorkItem(delegate
            {
                bool gotHealth = false;
                bool cdpOk = false;
                bool autoAttachOn = true;
                string splashM = _splashMode;
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + _port + "/health");
                    req.Proxy = null;
                    req.Timeout = 1400;
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    {
                        if ((int)resp.StatusCode == 200)
                        {
                            using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                            {
                                string body = sr.ReadToEnd();
                                gotHealth = true;
                                var h = _json.DeserializeObject(body) as Dictionary<string, object>;
                                object cdpVal;
                                if (h != null && h.TryGetValue("cdpConnected", out cdpVal) && cdpVal is bool)
                                {
                                    cdpOk = (bool)cdpVal;
                                }
                                object aaVal;
                                if (h != null && h.TryGetValue("autoAttachTheme", out aaVal) && aaVal is bool)
                                {
                                    autoAttachOn = (bool)aaVal;
                                }
                                object smVal;
                                if (h != null && h.TryGetValue("splashMode", out smVal) && smVal is string)
                                {
                                    splashM = (string)smVal;
                                }
                            }
                        }
                    }
                }
                catch { gotHealth = false; }
                _cdpProbeInFlight = false;
                if (!gotHealth || _petWin == null || _petWin.IsDisposed || !_petWin.IsHandleCreated) return;
                try
                {
                    _petWin.BeginInvoke((Action)delegate
                    {
                        bool changed = (_cdpConnected != cdpOk) || (_splashMode != splashM);
                        _cdpConnected = cdpOk;
                        _autoAttachTheme = autoAttachOn;
                        _splashMode = splashM;
                        if (changed) UpdateTrayMenuText();

                        long curMs = NowMs();
                        if (!capturedHasWin || cdpOk || !_bgEnabled)
                        {
                            _noCdpFirstSeenMs = 0;
                            if (cdpOk) _lastNotifiedNoCdpHwnd = IntPtr.Zero;
                            return;
                        }
                        if (_noCdpFirstSeenMs == 0)
                        {
                            _noCdpFirstSeenMs = curMs;
                            return;
                        }
                        // When autoAttachTheme is ON, give loop-companion ~18s to auto-relaunch silently before showing fallback balloon
                        long notifyDelayMs = _autoAttachTheme ? 18000 : 8000;
                        if (curMs - _noCdpFirstSeenMs >= notifyDelayMs &&
                            capturedHwnd != IntPtr.Zero &&
                            capturedHwnd != _lastNotifiedNoCdpHwnd &&
                            curMs - _lastRelaunchReqMs > 18000 &&
                            _trayIcon != null)
                        {
                            _lastNotifiedNoCdpHwnd = capturedHwnd;
                            string title = PickLang(
                                "哈基米主题未挂载（检测到 Antigravity 更新/普通启动）",
                                "哈基米主題未掛載（偵測到 Antigravity 更新/一般啟動）",
                                "Hakimi Theme Not Mounted (Antigravity Updated / Normal Launch)",
                                "ハキミテーマ未接続（Antigravity 更新/通常起動を検知）",
                                "하키미 테마 미연결 (Antigravity 업데이트/일반 실행 감지)"
                            );
                            string text = PickLang(
                                "点击此通知立即以主题模式重启 Antigravity，恢复 4K 壁纸与侧边栏按钮 ✨（也可随时右键右下角托盘星标启用）",
                                "點擊此通知立即以主題模式重啟 Antigravity，恢復 4K 桌布與側邊欄按鈕 ✨（也可隨時右鍵右下角系統匣星標啟用）",
                                "Click this notification to relaunch Antigravity in Theme Mode & restore 4K wallpaper + sidebar buttons ✨",
                                "この通知をクリックするとテーマモードで Antigravity を再起動し、4K壁紙とサイドバーボタンを復元します ✨",
                                "이 알림을 클릭하면 테마 모드로 Antigravity를 재시작하여 4K 배경과 사이드바 버튼을 복원합니다 ✨"
                            );
                            _trayIcon.ShowBalloonTip(10000, title, text, ToolTipIcon.Info);
                            Log("Shown no-CDP recovery balloon tip for Antigravity hwnd=" + capturedHwnd);
                        }
                    });
                }
                catch { }
            });
        }

        private void SyncBindingTick()
        {
            try
            {
                CheckCompanionLiveness();
                SyncPrefsFileVisibility();
                CheckAntigravityCdpAndNotify();
                if (_nativeDragging) return;

                if (!_boundToAgy)
                {
                    _dockedOnce = true;
                    if (_isPetVisible || _isOrbMode)
                    {
                        if (!_isShowingOnScreen)
                        {
                            ShowPetWindowNoActivate();
                            if (_isPanelOpen) ShowPanelWindow();
                        }
                        else
                        {
                            // Keep pet topmost above other Windows apps without stealing focus
                            Native.SetWindowPos(_petWin.Handle, Native.HWND_TOPMOST, 0, 0, 0, 0, Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE);
                        }
                    }
                    else if (_isShowingOnScreen)
                    {
                        HidePetWindow();
                        HidePanelWindow();
                    }
                    return;
                }

                IntPtr agyHwnd;
                RECT agyRect;
                HashSet<uint> agyPids;
                bool hasAgyRect = FindAntigravityMainWindow(out agyHwnd, out agyRect, out agyPids);
                bool agyRunning = agyPids.Count > 0;

                if (agyRunning && hasAgyRect && !_dockedOnce)
                {
                    _dockedOnce = true;
                    DockToAntigravity();
                }

                IntPtr fgHwnd = Native.GetForegroundWindow();
                uint fgPid = 0;
                if (fgHwnd != IntPtr.Zero) Native.GetWindowThreadProcessId(fgHwnd, out fgPid);
                bool shouldBeVisible = agyRunning && hasAgyRect && (agyPids.Contains(fgPid) || fgPid == _myPid);

                if (!shouldBeVisible)
                {
                    if (_isShowingOnScreen)
                    {
                        HidePetWindow();
                        HidePanelWindow();
                    }
                    _lastAgyRunning = agyRunning;
                    return;
                }

                if (_hasLastAgyRect && hasAgyRect)
                {
                    int dLeft = agyRect.Left - _lastAgyRect.Left;
                    int dRight = agyRect.Right - _lastAgyRect.Right;
                    int dBottom = agyRect.Bottom - _lastAgyRect.Bottom;
                    if (Math.Abs(dLeft) >= 1 || Math.Abs(dRight) >= 1 || Math.Abs(dBottom) >= 1)
                    {
                        RECT cur;
                        if (Native.GetWindowRect(_petWin.Handle, out cur))
                        {
                            int nx = cur.Left + dRight;
                            int ny = cur.Top + dBottom;
                            if (!_isOrbMode && !string.IsNullOrEmpty(_sideDockEdge))
                            {
                                double scSync = Native.GetDpiScale(_petWin.Handle);
                                RECT waSync = Native.GetWorkAreaForWindow(_petWin.Handle);
                                int sMinX, sMaxX, sMinY, sMaxY;
                                GetIdePetBounds(agyRect, waSync, cur.Width, cur.Height, scSync, out sMinX, out sMaxX, out sMinY, out sMaxY);
                                nx = GetSideDockTargetX(_sideDockEdge, _sideDockPeeking, sMinX, sMaxX, cur.Width);
                                ny = Math.Max(sMinY, Math.Min(sMaxY, cur.Top + dBottom));
                            }
                            MovePetWindowOrigin(nx, ny);
                            _savedFullX = nx;
                            _savedFullY = ny;
                            if (_hasSavedOrbPos) { _savedOrbX += dRight; _savedOrbY += dBottom; }
                            if (_hasStrollSub) { _strollSubX = nx; _strollSubY = ny; }
                            if (_isPanelOpen) PositionPanelNearPet();
                        }
                        _lastAgyRect = agyRect;
                    }
                }
                else if (hasAgyRect)
                {
                    _lastAgyRect = agyRect;
                    _hasLastAgyRect = true;
                }

                if (_isPetVisible || _isOrbMode)
                {
                    bool freshlyOpened = !_lastAgyRunning && agyRunning;
                    if (!_isShowingOnScreen)
                    {
                        ShowPetWindowNoActivate();
                        if (_isPanelOpen) ShowPanelWindow();
                        if (freshlyOpened && _isPetVisible) TriggerEntrance("launch");
                    }
                }
                _lastAgyRunning = agyRunning;
            }
            catch { }
        }

        private static double GetDouble(Dictionary<string, object> d, string key, double defVal)
        {
            object v;
            if (d != null && d.TryGetValue(key, out v) && v != null)
            {
                try
                {
                    double x = Convert.ToDouble(v, CultureInfo.InvariantCulture);
                    if (!double.IsNaN(x) && !double.IsInfinity(x)) return x;
                }
                catch { }
            }
            return defVal;
        }

        private static bool TryGetDouble(Dictionary<string, object> d, string key, out double val)
        {
            val = 0;
            object v;
            if (d != null && d.TryGetValue(key, out v) && v != null)
            {
                try
                {
                    double x = Convert.ToDouble(v, CultureInfo.InvariantCulture);
                    if (!double.IsNaN(x) && !double.IsInfinity(x)) { val = x; return true; }
                }
                catch { }
            }
            return false;
        }

        private static bool GetBool(Dictionary<string, object> d, string key, bool defVal)
        {
            object v;
            if (d != null && d.TryGetValue(key, out v) && v != null)
            {
                if (v is bool) return (bool)v;
                try { return Convert.ToBoolean(v, CultureInfo.InvariantCulture); } catch { }
            }
            return defVal;
        }

        private static string GetString(Dictionary<string, object> d, string key)
        {
            object v;
            return (d != null && d.TryGetValue(key, out v) && v != null) ? Convert.ToString(v, CultureInfo.InvariantCulture) : "";
        }

        private void OnWebMessage(string jsonStr)
        {
            try
            {
                var body = _json.DeserializeObject(jsonStr) as Dictionary<string, object>;
                if (body == null) return;
                string type = GetString(body, "type");
                if (string.IsNullOrEmpty(type)) return;

                double scale = Native.GetDpiScale(_petWin.Handle);

                if (type == "dragArm")
                {
                    if (_nativeDragging) return;
                    POINT dm;
                    Native.GetCursorPos(out dm);
                    double rawGrabX = 0, rawGrabY = 0, rawGrabTop = 0;
                    bool hasGrabX = TryGetDouble(body, "grabX", out rawGrabX);
                    bool hasGrabY = TryGetDouble(body, "grabY", out rawGrabY);
                    bool hasGrabTop = TryGetDouble(body, "grabTop", out rawGrabTop);
                    _dragArmed = true;
                    _dragArmSawNativeBtnDown = IsLeftButtonDown();
                    _dragArmAtMs = NowMs();
                    _dragArmMouseX = dm.X;
                    _dragArmMouseY = dm.Y;
                    _dragArmGrabX = rawGrabX;
                    _dragArmGrabY = rawGrabY;
                    _dragArmGrabTop = rawGrabTop;
                    _dragArmHasGrab = hasGrabX && hasGrabY;
                    _dragArmHasGrabTop = hasGrabX && hasGrabTop;
                    SetWinIgnoresMouse(false);
                }
                else if (type == "dragDisarm")
                {
                    _dragArmed = false;
                    _dragArmSawNativeBtnDown = false;
                }
                else if (type == "dragStart")
                {
                    _dragArmed = false;
                    _dragArmSawNativeBtnDown = false;
                    if (_nativeDragging) return;
                    POINT dm;
                    Native.GetCursorPos(out dm);
                    double rawGrabX = 0, rawGrabY = 0, rawGrabTop = 0;
                    bool hasGrabX = TryGetDouble(body, "grabX", out rawGrabX);
                    bool hasGrabY = TryGetDouble(body, "grabY", out rawGrabY);
                    bool hasGrabTop = TryGetDouble(body, "grabTop", out rawGrabTop);
                    BeginNativeDrag(dm, scale, hasGrabX && hasGrabY, rawGrabX, rawGrabY, hasGrabX && hasGrabTop, rawGrabTop, false);
                }
                else if (type == "dragRelease")
                {
                    _dragArmed = false;
                    _dragArmSawNativeBtnDown = false;
                    FinishNativeDrag();
                }
                else if (type == "dragCancel")
                {
                    _dragArmed = false;
                    _dragArmSawNativeBtnDown = false;
                    _nativeDragging = false;
                    _dragSawNativeBtnDown = false;
                    _dragVelX = 0;
                    _dragVelY = 0;
                    _hasDragActiveWa = false;
                    _hasDragSnapZone = false;
                    if (_dragNearComposer)
                    {
                        _dragNearComposer = false;
                        EvalPetJs("window.__petSetSnapPreview && window.__petSetSnapPreview(false);");
                        PostCompanion("/api/composer-snap-hover", "{\"active\":false}");
                    }
                    _landCoastActive = false;
                    _landCoastVx = 0;
                    _hasLandCoastWa = false;
                }
                else if (type == "composerRect")
                {
                    object rObj;
                    if (body.TryGetValue("rect", out rObj) && rObj is Dictionary<string, object>)
                    {
                        var r = (Dictionary<string, object>)rObj;
                        bool vis = GetBool(r, "visible", true);
                        double rl, rt, rr, rb;
                        if (vis && TryGetDouble(r, "relLeft", out rl) && TryGetDouble(r, "relTop", out rt) &&
                            TryGetDouble(r, "relRight", out rr) && TryGetDouble(r, "relBottom", out rb) &&
                            rr > rl && rb > rt)
                        {
                            _compRelLeft = rl;
                            _compRelTop = rt;
                            _compRelRight = rr;
                            _compRelBottom = rb;
                            _compRectValid = true;
                        }
                        else
                        {
                            _compRectValid = false;
                        }
                    }
                }
                else if (type == "alphaMask")
                {
                    int mw = (int)GetDouble(body, "w", 0);
                    int mh = (int)GetDouble(body, "h", 0);
                    string mhex = GetString(body, "hex");
                    DecodeAlphaMaskHex(mw, mh, mhex);
                }
                else if (type == "setWand")
                {
                    _wandActive = GetBool(body, "active", false);
                    _lastWandTickMs = 0;
                    if (!_wandActive)
                    {
                        _lastWandSentInside = false;
                        _lastWandSentNear = false;
                        _lastWandSentX = -9999;
                        _lastWandSentY = -9999;
                    }
                }
                else if (type == "strollState")
                {
                    bool stActive = GetBool(body, "active", false);
                    double stVx = GetDouble(body, "vx", 0);
                    double stVy = GetDouble(body, "vy", 0);
                    if (stActive && !_isOrbMode && !_nativeDragging && string.IsNullOrEmpty(_sideDockEdge) && (Math.Abs(stVx) > 0.1 || Math.Abs(stVy) > 0.1))
                    {
                        _nativeStrolling = true;
                        _nativeStrollVx = stVx;
                        _nativeStrollVy = stVy;
                        _lastStrollTickMs = NowMs();
                    }
                    else
                    {
                        _nativeStrolling = false;
                        _nativeStrollVx = 0;
                        _nativeStrollVy = 0;
                    }
                }
                else if (type == "drag")
                {
                    double dx = GetDouble(body, "dx", 0);
                    double dy = GetDouble(body, "dy", 0);
                    RECT f;
                    if (!Native.GetWindowRect(_petWin.Handle, out f)) return;
                    RECT wa = Native.GetWorkAreaForWindow(_petWin.Handle);
                    int padX = _isOrbMode ? 0 : (int)Math.Round(f.Width * 0.28);
                    int minX = wa.Left - padX;
                    int maxX = wa.Right - f.Width + padX;
                    int minY = _isOrbMode ? wa.Top : (wa.Top - ScalePx(16, scale));
                    int maxY = _isOrbMode ? (wa.Bottom - f.Height) : (wa.Bottom - f.Height + ScalePx(24, scale));
                    int nx = Math.Max(minX, Math.Min(maxX, f.Left + ScalePx(dx, scale)));
                    int ny = Math.Max(minY, Math.Min(maxY, f.Top + ScalePx(dy, scale)));
                    MovePetWindowOrigin(nx, ny);
                    if (_isOrbMode) { _savedOrbX = nx; _savedOrbY = ny; _hasSavedOrbPos = true; }
                    else { _savedFullX = nx; _savedFullY = ny; }
                    _strollSubX = nx; _strollSubY = ny; _hasStrollSub = true;
                    if (_isPanelOpen) PositionPanelNearPet();
                }
                else if (type == "strollStep")
                {
                    if (_isOrbMode || _nativeDragging) return;
                    double sdx = GetDouble(body, "dx", 0) * scale;
                    double sdy = GetDouble(body, "dy", 0) * scale;
                    RECT sf;
                    if (!Native.GetWindowRect(_petWin.Handle, out sf)) return;
                    RECT wa = Native.GetWorkAreaForWindow(_petWin.Handle);
                    int pad12 = ScalePx(12, scale);
                    int minXS = wa.Left + pad12;
                    int maxXS = Math.Max(minXS, wa.Right - sf.Width - pad12);
                    int minYS = wa.Top - ScalePx(16, scale);
                    int maxYS = wa.Bottom - sf.Height + ScalePx(24, scale);
                    if (!_hasStrollSub || Math.Abs(_strollSubX - sf.Left) > 3) _strollSubX = sf.Left;
                    _hasStrollSub = true;
                    double rawX = _strollSubX + sdx;
                    double rawY = sf.Top - sdy; // AppKit strollStep dy was +up
                    string hitSide = "";
                    if (sdx < 0 && rawX <= minXS) { rawX = minXS; hitSide = "left"; }
                    else if (sdx > 0 && rawX >= maxXS) { rawX = maxXS; hitSide = "right"; }
                    _strollSubX = rawX;
                    rawY = Math.Max(minYS, Math.Min(maxYS, rawY));
                    int snx = (int)Math.Round(rawX);
                    int sny = (int)Math.Round(rawY);
                    MovePetWindowOrigin(snx, sny);
                    _savedFullX = snx; _savedFullY = sny;
                    if (_isPanelOpen) PositionPanelNearPet();
                    if (hitSide.Length > 0) EvalPetJs("window.__petOnBoundary && window.__petOnBoundary('" + hitSide + "');");
                }
                else if (type == "floatOffset")
                {
                    if (_isOrbMode || _nativeDragging) return;
                    double offX = GetDouble(body, "x", 0);
                    double offY = GetDouble(body, "y", 0); // positive = UP
                    RECT ff;
                    if (!Native.GetWindowRect(_petWin.Handle, out ff)) return;
                    RECT wa = Native.GetWorkAreaForWindow(_petWin.Handle);
                    int pad40 = ScalePx(40, scale);
                    int pad12 = ScalePx(12, scale);
                    int fx = Math.Max(wa.Left - pad40, Math.Min(wa.Right - ff.Width + pad40, _savedFullX + ScalePx(offX, scale)));
                    int fy = Math.Max(wa.Top - pad12, Math.Min(wa.Bottom - ff.Height + pad12, _savedFullY - ScalePx(offY, scale)));
                    MovePetWindowOrigin(fx, fy);
                    if (_isPanelOpen) PositionPanelNearPet();
                }
                else if (type == "setSize")
                {
                    int targetSize = (int)Math.Round(GetDouble(body, "size", 240));
                    targetSize = Math.Max(180, Math.Min(340, targetSize));
                    if (targetSize == _savedSizeH) return;
                    _savedSizeH = targetSize;
                    if (_isOrbMode) return;
                    RECT cur;
                    if (!Native.GetWindowRect(_petWin.Handle, out cur)) return;
                    int logW, logH;
                    CalcPetLogicalDims(_savedSizeH, out logW, out logH);
                    int physW = ScalePx(logW, scale);
                    int physH = ScalePx(logH, scale);
                    int rx = (int)Math.Round(cur.Left + (cur.Width - physW) / 2.0);
                    int ry = cur.Bottom - physH; // Keep feet anchored on resize
                    _savedFullX = rx; _savedFullY = ry;
                    _strollSubX = rx; _strollSubY = ry; _hasStrollSub = true;
                    SetPetWindowPhysicalRect(rx, ry, physW, physH);
                    if (_isPanelOpen) PositionPanelNearPet();
                }
                else if (type == "panelToggle")
                {
                    SetPanelOpenState(!_isPanelOpen);
                }
                else if (type == "panel")
                {
                    SetPanelOpenState(GetBool(body, "open", false));
                }
                else if (type == "setBound")
                {
                    _boundToAgy = GetBool(body, "bound", false);
                    if (!_boundToAgy)
                    {
                        ClearSideDock();
                    }
                    SyncBindingTick();
                }
                else if (type == "dock")
                {
                    ClearSideDock();
                    _nativeStrolling = false;
                    _nativeStrollVx = 0;
                    _nativeStrollVy = 0;
                    RECT beforeF;
                    Native.GetWindowRect(_petWin.Handle, out beforeF);
                    DockToAntigravity();
                    RECT afterF;
                    Native.GetWindowRect(_petWin.Handle, out afterF);
                    _strollSubX = afterF.Left; _strollSubY = afterF.Top; _hasStrollSub = true;
                    double dxDock = (afterF.Left - beforeF.Left) / scale;
                    double dyDock = (afterF.Top - beforeF.Top) / scale;
                    int distDock = (int)Math.Round(Math.Sqrt(dxDock * dxDock + dyDock * dyDock));
                    EvalPetJs("window.__petOnDock && window.__petOnDock(" + distDock + ");");
                }
                else if (type == "focusAgy")
                {
                    IntPtr agyHwnd;
                    RECT agyRect;
                    HashSet<uint> agyPids;
                    if (FindAntigravityMainWindow(out agyHwnd, out agyRect, out agyPids) && agyHwnd != IntPtr.Zero)
                    {
                        if (Native.IsIconic(agyHwnd)) Native.ShowWindow(agyHwnd, Native.SW_RESTORE);
                        Native.SetForegroundWindow(agyHwnd);
                    }
                }
                else if (type == "hide")
                {
                    ApplyVisibility(false, GetBool(body, "orb", false), false);
                }
                else if (type == "show")
                {
                    ApplyVisibility(true, false, GetBool(body, "entrance", false));
                }
                else if (type == "close")
                {
                    ApplyVisibility(false, GetBool(body, "orb", false), false);
                    PostCompanion("/api/pet-visibility", "{\"visible\":false}");
                }
                else if (type == "quit")
                {
                    QuitPetFromUser();
                }
            }
            catch (Exception ex)
            {
                Log("OnWebMessage error: " + ex.Message);
            }
        }

        protected override void ExitThreadCore()
        {
            _internalDisposing = true;
            try { _fastTimer.Stop(); } catch { }
            try { _bindTimer.Stop(); } catch { }
            try
            {
                if (_trayIcon != null)
                {
                    _trayIcon.Visible = false;
                    _trayIcon.Dispose();
                    _trayIcon = null;
                }
            }
            catch { }
            try
            {
                if (_trayIconHandle != IntPtr.Zero)
                {
                    Native.DestroyIcon(_trayIconHandle);
                    _trayIconHandle = IntPtr.Zero;
                }
            }
            catch { }
            try { if (_petCtrl != null) _petCtrl.Close(); } catch { }
            try { if (_panelCtrl != null) _panelCtrl.Close(); } catch { }
            try { if (_petWin != null && !_petWin.IsDisposed) _petWin.Dispose(); } catch { }
            try { if (_panelWin != null && !_panelWin.IsDisposed) _panelWin.Dispose(); } catch { }
            base.ExitThreadCore();
        }
    }

    #endregion

    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            WebRequest.DefaultWebProxy = null;
            Native.EnablePerMonitorDpi();

            int port = 19829;
            string envPort = Environment.GetEnvironmentVariable("HAKIMI_PORT");
            int parsedEnvPort;
            if (!string.IsNullOrEmpty(envPort) && int.TryParse(envPort, out parsedEnvPort) && parsedEnvPort > 0)
            {
                port = parsedEnvPort;
            }
            string baseDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
            int companionPid = 0;

            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--port" && i + 1 < args.Length)
                {
                    int p;
                    if (int.TryParse(args[++i], out p) && p > 0) port = p;
                }
                else if (args[i] == "--base-dir" && i + 1 < args.Length)
                {
                    string d = args[++i];
                    if (Directory.Exists(d)) baseDir = d;
                }
                else if (args[i] == "--companion-pid" && i + 1 < args.Length)
                {
                    int pid;
                    if (int.TryParse(args[++i], out pid) && pid > 0) companionPid = pid;
                }
            }

            bool createdNew;
            using (var mutex = new Mutex(true, @"Local\AntigravityHakimiFloatingPetWin_" + port, out createdNew))
            {
                if (!createdNew) return 10; // Already running

                Native.timeBeginPeriod(1);
                try
                {
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    Application.Run(new HakimiPetApp(port, baseDir, companionPid));
                }
                finally
                {
                    Native.timeEndPeriod(1);
                    try { mutex.ReleaseMutex(); } catch { }
                }
            }
            return Environment.ExitCode;
        }
    }
}
