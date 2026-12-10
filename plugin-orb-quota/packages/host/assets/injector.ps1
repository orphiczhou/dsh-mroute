# P2.3a 语音注入器（常驻进程，UTF-8 行协议）
#
# 用途：为「右 Ctrl/Alt 按住说话 → 微信桌面版 Ctrl+Win 语音输入」提供底层按键注入。
# 只接受四个命令（防止被当成任意热键注入器）：
#   PING          -> OK|PONG
#   VOICE|start   -> 左 Ctrl down、左 Win down -> OK|start（幂等：已按住时不再按）
#   VOICE|stop    -> 左 Win up、左 Ctrl up（逆序）-> OK|stop（幂等：未按住时直接成功）
#   QUIT          -> 若按住则释放 -> BYE，退出
# 未知命令 -> ERR|unknown command，进程不崩。
#
# 扫描码来源（Windows Scan Code Set 1，物理键码）：
#   - 左 Ctrl：0x1D，普通键（无 extended 标志）
#   - 左 Win ：0x5B，扩展键（必须带 KEYEVENTF_EXTENDEDKEY）
#   - 用 SendInput + KEYEVENTF_SCANCODE 注入，而不是 VK：扫描码让接收方看到的是
#     真实的物理键（左右修饰键可区分），微信这类靠低级键盘钩子/热键表识别 Ctrl+Win
#     的客户端依赖这一点。
#
# 参考实现（MIT）：shimiei/dsh-wetype-voice，lib/injector.ps1（SendInput 扫描码思路、
# 常驻 pwsh 行协议）。本文件为改写：只保留本 spike 需要的四条命令，去掉热键字符串解析、
# 前台进程守卫与窗口探测，新增按住状态机、半按下回滚、退出/管道关闭/控制台中断释放、
# PC_VOICE_RECOVER 崩溃恢复。见插件根目录 NOTICE.md。

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

# 是否处于「由本进程按下、尚未释放」的状态。
$script:Held = $false

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class PcVoiceInput
{
    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }

    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT { public uint type; public INPUTUNION u; }

    public const uint INPUT_KEYBOARD = 1;
    public const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_SCANCODE = 0x0008;

    public const ushort SCAN_LEFT_CTRL = 0x1D;
    public const ushort SCAN_LEFT_WIN = 0x5B;

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    public delegate bool ConsoleCtrlHandler(uint ctrlType);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetConsoleCtrlHandler(ConsoleCtrlHandler handler, bool add);

    private static bool ctrlHandlerInstalled = false;
    private static ConsoleCtrlHandler ctrlHandler = OnConsoleCtrl;

    // 控制台 Ctrl+C / 关闭窗口时，在系统线程上补发 key-up 再让默认处理退出进程。
    // 返回 false = 不吞掉事件（默认行为照常终止）。
    private static bool OnConsoleCtrl(uint ctrlType)
    {
        SendKey(SCAN_LEFT_WIN, true, true);
        SendKey(SCAN_LEFT_CTRL, false, true);
        return false;
    }

    public static void InstallReleaseOnConsoleCtrl()
    {
        if (ctrlHandlerInstalled) return;
        SetConsoleCtrlHandler(ctrlHandler, true);
        ctrlHandlerInstalled = true;
    }

    public static uint SendKey(ushort scan, bool extended, bool up)
    {
        INPUT[] inputs = new INPUT[1];
        inputs[0].type = INPUT_KEYBOARD;
        inputs[0].u.ki.wVk = 0;
        inputs[0].u.ki.wScan = scan;
        inputs[0].u.ki.dwFlags = KEYEVENTF_SCANCODE
            | (extended ? KEYEVENTF_EXTENDEDKEY : 0)
            | (up ? KEYEVENTF_KEYUP : 0);
        inputs[0].u.ki.time = 0;
        inputs[0].u.ki.dwExtraInfo = IntPtr.Zero;
        return SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
    }
}
'@

function Write-Line {
    param([string] $Text)
    [Console]::Out.WriteLine($Text)
    [Console]::Out.Flush()
}

# 发送单个扫描码事件；SendInput 未完整吞下事件时抛错（调用方负责回滚/保持状态）。
function Send-Key {
    param([int] $Scan, [bool] $Extended, [bool] $Up)

    $sent = [PcVoiceInput]::SendKey([uint16]$Scan, $Extended, $Up)
    if ($sent -ne 1) {
        $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
        throw ('SendInput 失败（扫描码 0x{0:X2}，win32 {1}）' -f $Scan, $err)
    }
}

# 逆序释放两个键：先 Win 后 Ctrl。每一步独立尝试，返回错误文本（空串=全部成功）。
# 无论当前是否认为自己按着都执行——对已经抬起的键补发 key-up 是无害的，这是
# 「任何退出路径都不卡键」的兜底。
function Send-ReleaseAll {
    $errors = New-Object System.Collections.Generic.List[string]
    try { Send-Key -Scan ([PcVoiceInput]::SCAN_LEFT_WIN) -Extended $true -Up $true }
    catch { $errors.Add($_.Exception.Message) }
    try { Send-Key -Scan ([PcVoiceInput]::SCAN_LEFT_CTRL) -Extended $false -Up $true }
    catch { $errors.Add($_.Exception.Message) }
    return ($errors -join '; ')
}

function Start-Voice {
    if ($script:Held) { return 'OK|start' }

    Send-Key -Scan ([PcVoiceInput]::SCAN_LEFT_CTRL) -Extended $false -Up $false
    try {
        Send-Key -Scan ([PcVoiceInput]::SCAN_LEFT_WIN) -Extended $true -Up $false
    } catch {
        # 半按下回滚：只按下了 Ctrl 就失败时，立刻把 Ctrl 抬起来，避免卡键。
        $null = Send-ReleaseAll
        throw
    }
    $script:Held = $true
    return 'OK|start'
}

function Stop-Voice {
    if (-not $script:Held) { return 'OK|stop' }

    $err = Send-ReleaseAll
    if (-not [string]::IsNullOrEmpty($err)) {
        # 释放不完整：保持 Held，允许后续 stop 重试（重复 key-up 无害）。
        throw ('释放按键失败：' + $err)
    }
    $script:Held = $false
    return 'OK|stop'
}

try {
    # 崩溃恢复：上一个 helper 在按住状态被强杀时，由管理器带 PC_VOICE_RECOVER=1 重启；
    # 启动先补发 key-up（对未按下的键无害），再进入 READY。
    if ($env:PC_VOICE_RECOVER -eq '1') {
        $recoverError = Send-ReleaseAll
        if (-not [string]::IsNullOrEmpty($recoverError)) {
            [Console]::Error.WriteLine('PC_VOICE_RECOVER 释放失败：' + $recoverError)
        }
    }

    # 控制台 Ctrl+C：先装好释放钩子，再宣告 READY。
    [PcVoiceInput]::InstallReleaseOnConsoleCtrl()

    Write-Line 'READY|1'

    while ($true) {
        $line = [Console]::In.ReadLine()
        if ($null -eq $line) { break }   # 管道关闭（管理器退出）→ finally 释放
        $line = $line.Trim()
        if ($line -eq '') { continue }

        if ($line -eq 'PING') {
            Write-Line 'OK|PONG'
            continue
        }
        if ($line -eq 'VOICE|start') {
            try { Write-Line (Start-Voice) }
            catch { Write-Line ('ERR|' + $_.Exception.Message) }
            continue
        }
        if ($line -eq 'VOICE|stop') {
            try { Write-Line (Stop-Voice) }
            catch { Write-Line ('ERR|' + $_.Exception.Message) }
            continue
        }
        if ($line -eq 'QUIT') {
            if ($script:Held) {
                $null = Send-ReleaseAll
                $script:Held = $false
            }
            Write-Line 'BYE'
            break
        }

        Write-Line 'ERR|unknown command'
    }
} finally {
    # 正常退出、异常、stdin 关闭都走这里：无条件补发 key-up，杜绝卡键。
    try { $null = Send-ReleaseAll } catch { }
    $script:Held = $false
}
