import AppKit
import WebKit

private enum LaunchFailure: LocalizedError {
    case invalidPort
    var errorDescription: String? { "本地服务返回了无效的启动地址。" }
}

@MainActor
final class Studio: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var service: Process?
    private var lifetime: Pipe?
    private var origin: URL?
    private var isClosing = false
    private var startTimeout: DispatchWorkItem?
    private var errorShown = false
    private let smokeTest = CommandLine.arguments.contains("--smoke-test")
    private var testDirectory: URL?
    private(set) var exitStatus: Int32 = 0

    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenu()
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1152, height: 768),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "CoCraft"
        window.minSize = NSSize(width: 360, height: 460)
        window.setFrameAutosaveName("Studio")
        window.center()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        window.contentView = webView
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        do { try launchService() } catch { report(error.localizedDescription) }
    }

    private func launchService() throws {
        let resources = Bundle.main.resourceURL!
        let files = FileManager.default
        let support: URL
        if smokeTest {
            support = files.temporaryDirectory.appendingPathComponent("cocraft-test-" + UUID().uuidString)
            testDirectory = support
        } else {
            let root = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                     appropriateFor: nil, create: true)
            let current = root.appendingPathComponent("cocraft")
            let previous = root.appendingPathComponent("we-family")
            support = files.fileExists(atPath: current.path) || !files.fileExists(atPath: previous.path) ? current : previous
        }
        try files.createDirectory(at: support, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let token = UUID().uuidString + UUID().uuidString
        let child = Process()
        child.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/node")
        child.arguments = [resources.appendingPathComponent("server/index.mjs").path]
        child.currentDirectoryURL = support
        var env = ProcessInfo.processInfo.environment
        env["COCRAFT_DESKTOP"] = "1"
        env["PORT"] = "0"
        env["COCRAFT_TOKEN"] = token
        env["COCRAFT_DATA_DIR"] = support.path
        env["COCRAFT_WEB_DIR"] = resources.appendingPathComponent("web").path
        env["COCRAFT_SKILLS_DIR"] = resources.appendingPathComponent("skills").path
        child.environment = env
        let stdout = Pipe()
        let stdin = Pipe()
        child.standardOutput = stdout
        child.standardInput = stdin
        lifetime = stdin
        child.terminationHandler = { process in
            Task { @MainActor in
                guard !self.isClosing else { return }
                self.report("本地服务已退出（状态码 \(process.terminationStatus)）。请重新打开应用。")
            }
        }
        try child.run()
        service = child
        try stdin.fileHandleForReading.close()
        try stdout.fileHandleForWriting.close()
        let timeout = DispatchWorkItem { [weak self] in self?.report("本地服务启动超时。请重新打开应用。") }
        startTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 30, execute: timeout)
        Task {
            do {
                for try await line in stdout.fileHandleForReading.bytes.lines {
                    if origin == nil {
                        guard let record = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Int],
                              let port = record["port"], (1...65535).contains(port),
                              let url = URL(string: "http://127.0.0.1:\(port)/") else { throw LaunchFailure.invalidPort }
                        startTimeout?.cancel()
                        origin = url
                        let cookie = HTTPCookie(properties: [.name: "wf_desktop", .value: token,
                            .domain: "127.0.0.1", .path: "/", HTTPCookiePropertyKey("HttpOnly"): "TRUE"])!
                        await webView.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
                        webView.load(URLRequest(url: url))
                    }
                }
            } catch { if !isClosing { report(error.localizedDescription) } }
        }
    }

    private func report(_ message: String) {
        guard !errorShown, !isClosing else { return }
        errorShown = true
        startTimeout?.cancel()
        if smokeTest {
            FileHandle.standardError.write(Data((message + "\n").utf8))
            exitStatus = 1
            NSApp.terminate(nil)
            return
        }
        let alert = NSAlert()
        alert.messageText = "CoCraft 无法继续运行"
        alert.informativeText = message
        alert.addButton(withTitle: "退出")
        alert.beginSheetModal(for: window) { _ in NSApp.terminate(nil) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let origin, let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        let local = url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
        if local {
            if navigationAction.shouldPerformDownload { decisionHandler(.download); return }
            if navigationAction.targetFrame == nil { decisionHandler(.cancel); webView.load(navigationAction.request); return }
            decisionHandler(.allow)
        } else if url.scheme == "blob" && navigationAction.shouldPerformDownload {
            decisionHandler(.download)
        } else {
            decisionHandler(.cancel)
            if navigationAction.navigationType == .linkActivated && ["https", "http", "mailto"].contains(url.scheme ?? "") {
                NSWorkspace.shared.open(url)
            }
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.url : nil) }
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        let failure = error as NSError
        guard !(failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled) else { return }
        let alert = NSAlert(error: error)
        alert.messageText = "文件未能保存"
        alert.beginSheetModal(for: window)
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.urls : nil) }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { report(error.localizedDescription) }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard smokeTest else { return }
        Task {
            do {
                let result = try await webView.callAsyncJavaScript("""
                    for (let attempt = 0; attempt < 80 && !document.querySelector('button.settings-button:not(:disabled)'); attempt++)
                      await new Promise(resolve => setTimeout(resolve, 100));
                    const [skills, settings] = await Promise.all(['/api/skills', '/api/settings'].map(async path => {
                      const response = await fetch(path);
                      if (!response.ok) throw new Error(path + ' 返回 ' + response.status);
                      return response.json();
                    }));
                    if (!document.querySelector('button.settings-button:not(:disabled)') || !skills.some(skill => skill.slug === 'shape-a-brief') ||
                        settings.baseURL !== 'http://127.0.0.1:4000/v1')
                      throw new Error('桌面界面、技能目录或 LiteLLM 网关默认设置不完整');
                    return document.title;
                    """, arguments: [:], in: nil, contentWorld: .page)
                print("WKWebView 已渲染，技能 API 已认证，应用即将退出：\(result ?? "")")
                NSApp.terminate(nil)
            } catch { report(error.localizedDescription) }
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) {
        isClosing = true
        try? lifetime?.fileHandleForWriting.close()
        if service?.isRunning == true { service?.terminate(); service?.waitUntilExit() }
        if let testDirectory { try? FileManager.default.removeItem(at: testDirectory) }
        if exitStatus != 0 { exit(exitStatus) }
    }
    private func installMenu() {
        let menu = NSMenu()
        let appItem = menu.addItem(withTitle: "CoCraft", action: nil, keyEquivalent: "")
        let app = NSMenu()
        app.addItem(withTitle: "退出 CoCraft", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = app
        let editItem = menu.addItem(withTitle: "编辑", action: nil, keyEquivalent: "")
        let edit = NSMenu(title: "编辑")
        for (title, action, key) in [("撤销", "undo:", "z"), ("剪切", "cut:", "x"), ("复制", "copy:", "c"),
                                    ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        editItem.submenu = edit
        let windowItem = menu.addItem(withTitle: "窗口", action: nil, keyEquivalent: "")
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowItem.submenu = windowMenu
        NSApp.windowsMenu = windowMenu
        NSApp.mainMenu = menu
    }
}

@main
enum Main {
    @MainActor static func main() {
        let application = NSApplication.shared
        let studio = Studio()
        application.delegate = studio
        application.setActivationPolicy(.regular)
        withExtendedLifetime(studio) { application.run() }
    }
}
