export async function windowsPrivate(paths: string[]) {
  const script = `$ErrorActionPreference = 'Stop'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$trusted = @($sid, 'S-1-5-18', 'S-1-5-32-544')
$write = [int][Security.AccessControl.FileSystemRights]::Write -bor [int][Security.AccessControl.FileSystemRights]::Delete -bor [int][Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [int][Security.AccessControl.FileSystemRights]::ChangePermissions -bor [int][Security.AccessControl.FileSystemRights]::TakeOwnership
foreach ($file in (ConvertFrom-Json $env:CORLETH_ACL_PATHS)) {
  $item = Get-Item -LiteralPath $file -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe installation link' }
  $acl = Get-Acl -LiteralPath $file
  if ($trusted -notcontains $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value) { throw 'Unsafe installation owner' }
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq 'Allow' -and ([int]$rule.FileSystemRights -band $write) -and $trusted -notcontains $rule.IdentityReference.Value) { throw 'Shared-writable installation' }
  }
}`
  const proc = Bun.spawn(["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, CORLETH_ACL_PATHS: JSON.stringify(paths) },
    stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true,
  })
  const timer = setTimeout(() => proc.kill(), 10000)
  try {
    if (await proc.exited) throw new Error("Corleth installation is not privately managed")
  } finally {
    clearTimeout(timer)
  }
}
