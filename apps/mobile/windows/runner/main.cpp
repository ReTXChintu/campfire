#include <flutter/dart_project.h>
#include <flutter/flutter_view_controller.h>
#include <shlobj.h>
#include <windows.h>

#include <string>

#include "flutter_window.h"
#include "utils.h"

// The app's settings and saved sign-in live in a folder named after the company and product in
// Runner.rc (path_provider, shared_preferences and flutter_secure_storage all read them from the
// exe). The product was "campfire_mobile" up to 1.9, so the folder is moved once to the new name,
// before any plugin looks for it: without this an update would sign everyone out. Change the
// company or product name again and this has to learn the next move too.
static void MoveOldAppData(const KNOWNFOLDERID &folder) {
  PWSTR base = nullptr;
  if (FAILED(::SHGetKnownFolderPath(folder, KF_FLAG_DEFAULT, nullptr, &base))) {
    ::CoTaskMemFree(base);
    return;
  }
  const std::wstring company = std::wstring(base) + L"\\io.iboon\\";
  ::CoTaskMemFree(base);
  const std::wstring before = company + L"campfire_mobile";
  const std::wstring now = company + L"Campfire";
  if (::GetFileAttributesW(before.c_str()) != INVALID_FILE_ATTRIBUTES &&
      ::GetFileAttributesW(now.c_str()) == INVALID_FILE_ATTRIBUTES) {
    ::MoveFileW(before.c_str(), now.c_str());
  }
}

// WebView2 keeps its browser profile in a folder beside the exe unless told otherwise, and an
// installed app's folder (Program Files) can't be written to: every web view then fails to start
// ("Access is denied") and other sites' players never load. So the profile goes with the app's
// other per-user data. A build folder can be written to, so this only ever shows in an installed
// app: try a change to the web view from a folder that can't be (or from the installer).
static void UseWritableWebViewFolder() {
  if (::GetEnvironmentVariableW(L"WEBVIEW2_USER_DATA_FOLDER", nullptr, 0) > 0) return;
  PWSTR base = nullptr;
  if (FAILED(::SHGetKnownFolderPath(FOLDERID_LocalAppData, KF_FLAG_CREATE, nullptr, &base))) {
    ::CoTaskMemFree(base);
    return;
  }
  const std::wstring folder = std::wstring(base) + L"\\io.iboon\\Campfire\\WebView2";
  ::CoTaskMemFree(base);
  ::SHCreateDirectoryExW(nullptr, folder.c_str(), nullptr);
  ::SetEnvironmentVariableW(L"WEBVIEW2_USER_DATA_FOLDER", folder.c_str());
}

int APIENTRY wWinMain(_In_ HINSTANCE instance, _In_opt_ HINSTANCE prev,
                      _In_ wchar_t *command_line, _In_ int show_command) {
  // Attach to console when present (e.g., 'flutter run') or create a
  // new console when running with a debugger.
  if (!::AttachConsole(ATTACH_PARENT_PROCESS) && ::IsDebuggerPresent()) {
    CreateAndAttachConsole();
  }

  // Initialize COM, so that it is available for use in the library and/or
  // plugins.
  ::CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

  MoveOldAppData(FOLDERID_RoamingAppData);
  MoveOldAppData(FOLDERID_LocalAppData);
  UseWritableWebViewFolder();

  flutter::DartProject project(L"data");

  std::vector<std::string> command_line_arguments =
      GetCommandLineArguments();

  project.set_dart_entrypoint_arguments(std::move(command_line_arguments));

  FlutterWindow window(project);
  Win32Window::Point origin(10, 10);
  Win32Window::Size size(1280, 720);
  if (!window.Create(L"Campfire", origin, size)) {
    return EXIT_FAILURE;
  }
  window.SetQuitOnClose(true);

  ::MSG msg;
  while (::GetMessage(&msg, nullptr, 0, 0)) {
    ::TranslateMessage(&msg);
    ::DispatchMessage(&msg);
  }

  ::CoUninitialize();
  return EXIT_SUCCESS;
}
