// Stable Windows console launcher. Updates replace the small path pointer, not
// an executable locked by Windows. No shell, telemetry or network access.
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#include <windows.h>
#include <wchar.h>
#include <stdio.h>
#include <string.h>

static BOOL WINAPI control(DWORD event) {
  return event == CTRL_C_EVENT || event == CTRL_BREAK_EVENT;
}

int wmain(void) {
  wchar_t location[32768], pointer[32768], binary[32768], command[32768];
  DWORD length = GetModuleFileNameW(NULL, location, 32768);
  if (!length || length >= 32768) return 1;
  wchar_t *slash = wcsrchr(location, L'\\');
  if (!slash) return 1;
  *slash = 0;
  if (swprintf(pointer, 32768, L"%ls\\corleth-path.txt", location) < 0) return 1;
  HANDLE file = CreateFileW(pointer, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE,
    NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  if (file == INVALID_HANDLE_VALUE) return 1;
  BY_HANDLE_FILE_INFORMATION info;
  char value[128];
  DWORD size = 0;
  BOOL ok = GetFileInformationByHandle(file, &info) && !(info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)
    && ReadFile(file, value, sizeof(value) - 1, &size, NULL);
  CloseHandle(file);
  if (!ok || size < 14 || size >= sizeof(value) - 1) return 1;
  while (size && (value[size - 1] == '\n' || value[size - 1] == '\r')) size--;
  value[size] = 0;
  for (DWORD i = 0; i < size; i++) {
    char c = value[i];
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
        || c == '.' || c == '-' || c == '+' || c == '_')) return 1;
  }
  if (value[0] < '0' || value[0] > '9' || strstr(value, "..")) return 1;
  wchar_t version[128];
  if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value, -1, version, 128)) return 1;
  if (swprintf(binary, 32768, L"%ls\\..\\lib\\corleth\\%ls\\corleth.exe", location, version) < 0) return 1;
  const wchar_t *tail = GetCommandLineW();
  BOOL quoted = FALSE;
  while (*tail) {
    if (*tail == L'"') quoted = !quoted;
    else if (!quoted && (*tail == L' ' || *tail == L'\t')) break;
    tail++;
  }
  if (swprintf(command, 32768, L"\"%ls\"%ls", binary, tail) < 0) return 1;
  STARTUPINFOW startup = { .cb = sizeof(STARTUPINFOW), .dwFlags = STARTF_USESTDHANDLES };
  startup.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
  startup.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
  startup.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  PROCESS_INFORMATION child = {0};
  SetConsoleCtrlHandler(control, TRUE);
  if (!CreateProcessW(binary, command, NULL, NULL, TRUE, 0, NULL, NULL, &startup, &child)) {
    fwprintf(stderr, L"Corleth could not start. Reinstall using the dashboard command.\n");
    return 1;
  }
  CloseHandle(child.hThread);
  WaitForSingleObject(child.hProcess, INFINITE);
  DWORD code = 1;
  GetExitCodeProcess(child.hProcess, &code);
  CloseHandle(child.hProcess);
  return (int)code;
}
