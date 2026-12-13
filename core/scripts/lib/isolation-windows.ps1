# SPDX-License-Identifier: AGPL-3.0-or-later
# ENG-36 (experimental, not verified on a Windows host by the release pipeline): protect the engine process so a
# command started by the same user cannot read its memory or environment (where the API key lives) or rewrite its
# DACL to grant itself that access. Prints one JSON line; any failure is {"hardened":false,...}.
param([Parameter(Mandatory = $true)][int]$TargetPid)
$ErrorActionPreference = 'Stop'
try {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
public static class ReckonProcessGuard {
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll")] static extern uint SetSecurityInfo(IntPtr handle, int type, uint info, IntPtr owner, IntPtr group, byte[] dacl, IntPtr sacl);
    const uint WRITE_DAC = 0x00040000, READ_CONTROL = 0x00020000, PROCESS_VM_READ = 0x0010, PROCESS_QUERY_INFORMATION = 0x0400;
    const uint LIMITED = 0x1000 | 0x00100000 | 0x0001; // query limited information, synchronize, terminate
    public static string Harden(int pid) {
        if (new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator))
            return Fail("the engine runs elevated; an elevated command can bypass any process DACL");
        IntPtr handle = OpenProcess(WRITE_DAC | READ_CONTROL, false, pid);
        if (handle == IntPtr.Zero) return Fail("cannot open the engine process: " + Marshal.GetLastWin32Error());
        try {
            var acl = new RawAcl(GenericAcl.AclRevision, 3);
            acl.InsertAce(0, new CommonAce(AceFlags.None, AceQualifier.AccessAllowed, 0x001FFFFF, new SecurityIdentifier("S-1-5-18"), false, null));
            acl.InsertAce(1, new CommonAce(AceFlags.None, AceQualifier.AccessAllowed, (int)LIMITED, new SecurityIdentifier("S-1-3-4"), false, null));
            acl.InsertAce(2, new CommonAce(AceFlags.None, AceQualifier.AccessAllowed, (int)LIMITED, WindowsIdentity.GetCurrent().User, false, null));
            var bytes = new byte[acl.BinaryLength];
            acl.GetBinaryForm(bytes, 0);
            // SE_KERNEL_OBJECT, DACL | PROTECTED_DACL
            uint status = SetSecurityInfo(handle, 6, 0x00000004 | 0x80000000, IntPtr.Zero, IntPtr.Zero, bytes, IntPtr.Zero);
            if (status != 0) return Fail("SetSecurityInfo failed: " + status);
        } finally { CloseHandle(handle); }
        // Verify as a same-user process (this script is one): both must now be refused.
        foreach (uint probe in new uint[] { PROCESS_VM_READ | PROCESS_QUERY_INFORMATION, WRITE_DAC }) {
            IntPtr again = OpenProcess(probe, false, pid);
            if (again != IntPtr.Zero) { CloseHandle(again); return Fail("a same-user process can still open the engine with access " + probe); }
        }
        return "{\"hardened\":true}";
    }
    static string Fail(string reason) { return "{\"hardened\":false,\"reason\":\"" + reason.Replace("\\", "/").Replace("\"", "'") + "\"}"; }
}
'@
[Console]::Out.WriteLine([ReckonProcessGuard]::Harden($TargetPid))
} catch {
  $reason = ($_.Exception.Message -replace '["\\\r\n]', ' ')
  [Console]::Out.WriteLine('{"hardened":false,"reason":"' + $reason + '"}')
}
