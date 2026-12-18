Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
extraArgs = ""
Dim i, a
For i = 0 To WScript.Arguments.Count - 1
  a = WScript.Arguments(i)
  If InStr(a, " ") > 0 Or InStr(a, vbTab) > 0 Then
    extraArgs = extraArgs & " """ & Replace(a, """", """""") & """"
  Else
    extraArgs = extraArgs & " " & a
  End If
Next
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & scriptDir & "\start-windows.ps1""" & extraArgs
shell.Run cmd, 0, False
