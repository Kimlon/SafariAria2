import AppKit
import Foundation

enum Aria2Command: String {
    case check, classifyDownload, download, tasks, progress
    case reveal, cancel, retry, deleteRecord, deleteWithFiles
}

enum Aria2RPC {
    private static let endpoint = URL(string: "http://127.0.0.1:6800/jsonrpc")!
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 5
        configuration.timeoutIntervalForResource = 8
        configuration.httpShouldSetCookies = false
        configuration.connectionProxyDictionary = [:]
        return URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
    }()
    private static let sizeProbe: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 3
        configuration.timeoutIntervalForResource = 4
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        return URLSession(configuration: configuration, delegate: SizeProbeRedirects(), delegateQueue: nil)
    }()
    private static let progressKeys = ["totalLength", "completedLength"]
    private static let taskKeys = progressKeys + ["gid", "files", "bittorrent", "status", "downloadSpeed"]
    private static let downloadsFolder = URL.downloadsDirectory.resolvingSymlinksInPath()

    static func send(command: Aria2Command, url rawURL: String?, gid rawGID: String?, secret: String, thresholdBytes: String? = nil) async -> [String: Any] {
        let auth: [Any] = secret.isEmpty ? [] : ["token:" + secret]
        do {
            switch command {
            case .check:
                guard let result = try await call("aria2.getVersion", auth) as? [String: Any],
                      let version = result["version"] as? String else { throw RequestError.invalidReply }
                return ["status": "connected", "version": version]
            case .classifyDownload, .download:
                guard let url = downloadURL(rawURL) else {
                    if command == .classifyDownload { return ["status": "native"] }
                    throw RequestError.message("请输入有效的 HTTP 或 HTTPS 下载链接。")
                }
                if command == .classifyDownload {
                    let size = try? await downloadSize(url)
                    let threshold = byteCount(thresholdBytes) ?? 50 * 1024 * 1024
                    return ["status": (size ?? 0) > threshold ? "large" : "native"]
                }
                let gid = try await add(urls: [url.absoluteString], auth: auth)
                return ["status": "accepted", "gid": gid]
            case .tasks:
                let batches = try await multicall([
                    ["methodName": "aria2.tellActive", "params": auth + [taskKeys]],
                    ["methodName": "aria2.tellWaiting", "params": auth + [0, 50, taskKeys]],
                    ["methodName": "aria2.tellStopped", "params": auth + [-1, 10, taskKeys]]
                ])
                let tasks = batches.flatMap { $0 }.compactMap { DownloadTask($0) }
                return ["status": "listed", "tasks": tasks.map { $0.summary }]
            case .progress:
                guard let active = try await call("aria2.tellActive", auth + [progressKeys]) as? [[String: Any]] else {
                    throw RequestError.invalidReply
                }
                let sizes = active.map { bytes($0, "totalLength") }
                let total = sizes.reduce(0, +)
                let completed = zip(active, sizes).reduce(0.0) { value, item in
                    value + min(bytes(item.0, "completedLength"), item.1)
                }
                let percent = total > 0 && sizes.allSatisfy { $0 > 0 } ? Int(completed / total * 100) : -1
                return ["status": "progress", "count": active.count, "percent": percent]
            case .reveal, .cancel, .retry, .deleteRecord, .deleteWithFiles:
                guard let gid = rawGID, gid.range(of: "^[0-9a-f]{16}$", options: .regularExpression) != nil else {
                    throw RequestError.message("下载任务无效。")
                }
                return try await perform(command, gid: gid, auth: auth)
            }
        } catch let error as URLError where error.code == .cannotConnectToHost {
            return ["status": "unavailable", "message": "连不上本机 aria2。请确认 6800 端口正在监听。"]
        } catch RequestError.message(let message) {
            return ["status": "rejected", "message": message]
        } catch RequestError.rejected {
            let message = command == .download
                ? "aria2 拒绝了请求。请检查下载链接或 aria2 状态。"
                : "aria2 拒绝了请求。请刷新后检查任务状态。"
            return ["status": "rejected", "message": message]
        } catch {
            let message: String
            switch command {
            case .check, .download:
                message = "本机 aria2 未返回有效响应。发送下载后请先检查 aria2 队列。"
            case .tasks, .progress:
                message = "未能读取本机 aria2 的任务列表。"
            default:
                message = "未能确认操作结果，请查看当前任务状态。"
            }
            return ["status": "unknown", "message": message]
        }
    }

    private static func downloadSize(_ url: URL) async throws -> UInt64? {
        var request = URLRequest(url: url)
        request.httpMethod = "HEAD"
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        guard let head = try await probeHeaders(request) else { return nil }
        if head.statusCode == 200, let length = byteCount(head.value(forHTTPHeaderField: "Content-Length")) { return length }
        guard [200, 403, 405, 501].contains(head.statusCode) else { return nil }

        request.httpMethod = "GET"
        request.setValue("bytes=0-0", forHTTPHeaderField: "Range")
        guard let response = try await probeHeaders(request) else { return nil }
        if response.statusCode == 200 { return byteCount(response.value(forHTTPHeaderField: "Content-Length")) }
        guard response.statusCode == 206,
              let range = response.value(forHTTPHeaderField: "Content-Range")?.lowercased(),
              range.hasPrefix("bytes 0-0/") else { return nil }
        return byteCount(String(range.dropFirst("bytes 0-0/".count)))
    }

    private static func probeHeaders(_ request: URLRequest) async throws -> HTTPURLResponse? {
        // A server may ignore Range and start sending the whole file.
        let (bytes, response) = try await sizeProbe.bytes(for: request)
        bytes.task.cancel()
        guard let http = response as? HTTPURLResponse else { return nil }
        let encoding = http.value(forHTTPHeaderField: "Content-Encoding")?.lowercased()
        return encoding == nil || encoding == "identity" ? http : nil
    }

    private static func byteCount(_ value: String?) -> UInt64? {
        guard let value, value.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
        return UInt64(value)
    }

    private static func perform(_ command: Aria2Command, gid: String, auth: [Any]) async throws -> [String: Any] {
        guard let value = try await call("aria2.tellStatus", auth + [gid, taskKeys]) as? [String: Any],
              let task = DownloadTask(value) else { throw RequestError.invalidReply }

        switch command {
        case .reveal:
            guard task.state == .complete, let file = task.paths.first else {
                throw RequestError.message("找不到已完成的下载文件。")
            }
            guard NSWorkspace.shared.selectFile(file.path, inFileViewerRootedAtPath: file.deletingLastPathComponent().path) else {
                throw RequestError.message("Finder 无法选中该文件，文件可能已移动。")
            }
            return ["status": "ok", "message": "已在 Finder 中选中。"]
        case .cancel:
            guard task.state.isQueued else { throw RequestError.message("这项任务已经停止。") }
            _ = try await call("aria2.remove", auth + [gid])
            return ["status": "ok", "message": "已取消下载。"]
        case .retry:
            guard task.state.canRetry, !task.sources.isEmpty else {
                throw RequestError.message("原任务没有可用的下载地址。")
            }
            var options = ["continue": "true", "allow-overwrite": "false", "auto-file-renaming": "false"]
            if let file = task.paths.first {
                try await ensurePathsAreIdle([file], auth: auth)
                options["dir"] = file.deletingLastPathComponent().path
                options["out"] = file.lastPathComponent
            } else if let previous = try? await call("aria2.getOption", auth + [gid]) as? [String: String] {
                options["dir"] = previous["dir"]
                options["out"] = previous["out"]
            }
            let newGID = try await add(urls: task.sources, options: options, auth: auth)
            // Remove the old result only after aria2 accepts the replacement.
            if (try? await call("aria2.removeDownloadResult", auth + [gid])) == nil {
                return ["status": "ok", "message": "已恢复下载，原来的记录仍可在历史中查看。", "gid": newGID]
            }
            return ["status": "ok", "message": "已恢复下载。", "gid": newGID]
        case .deleteRecord, .deleteWithFiles:
            guard task.state.canDelete else { throw RequestError.message("这项任务当前不能删除记录。") }
            let moved = command == .deleteWithFiles ? try await recycleFiles(for: task, auth: auth) : 0
            do {
                _ = try await call("aria2.removeDownloadResult", auth + [gid])
            } catch where moved > 0 {
                throw RequestError.message("文件已移到废纸篓，下载记录仍在。")
            }
            let message = moved > 0 ? "已删除记录，关联文件已移到废纸篓。" : "已删除下载记录。"
            return ["status": "ok", "message": message]
        default:
            throw RequestError.invalidReply
        }
    }

    private static func recycleFiles(for task: DownloadTask, auth: [Any]) async throws -> Int {
        guard !task.paths.isEmpty, task.paths.allSatisfy({ isInDownloads($0) }) else {
            throw RequestError.message("可在「下载」目录内移除关联文件。")
        }
        try await ensurePathsAreIdle(task.paths, auth: auth)
        var paths = task.paths
        if task.state == .removed, let file = task.paths.first, task.paths.count == 1 {
            paths.append(file.appendingPathExtension("aria2"))
        }
        var files: [URL] = []
        for path in paths {
            do {
                let info = try path.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
                guard info.isRegularFile == true, info.isSymbolicLink != true else {
                    throw RequestError.message("有无法安全移除的关联文件，记录已保留。")
                }
                files.append(path)
            } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
                continue
            }
        }
        if !files.isEmpty {
            do {
                let moved = try await NSWorkspace.shared.recycle(files)
                guard moved.count == files.count else { throw RequestError.invalidReply }
            } catch {
                throw RequestError.message("有文件未能移到废纸篓，记录已保留。")
            }
        }
        return files.count
    }

    private static func ensurePathsAreIdle(_ paths: [URL], auth: [Any]) async throws {
        let targets = Set(paths.map { $0.resolvingSymlinksInPath().path })
        let batches = try await multicall([
            ["methodName": "aria2.tellActive", "params": auth + [["files"]]],
            ["methodName": "aria2.tellWaiting", "params": auth + [0, Int32.max, ["files"]]]
        ])
        for item in batches.flatMap({ $0 }) {
            let paths = DownloadTask.paths(in: item)
            if paths.contains(where: { targets.contains($0.resolvingSymlinksInPath().path) }) {
                throw RequestError.message("已有任务正在使用这个文件，请在下载列表中查看。")
            }
        }
    }

    private static func add(urls: [String], options: [String: String]? = nil, auth: [Any]) async throws -> String {
        var parameters = auth + [urls]
        if let options { parameters.append(options) }
        guard let gid = try await call("aria2.addUri", parameters) as? String, !gid.isEmpty else {
            throw RequestError.invalidReply
        }
        return gid
    }

    private static func multicall(_ calls: [[String: Any]]) async throws -> [[[String: Any]]] {
        guard let results = try await call("system.multicall", [calls]) as? [Any], results.count == calls.count else {
            throw RequestError.invalidReply
        }
        return try results.map { result in
            if let error = result as? [String: Any] { throw rpcError(error) }
            guard let wrapper = result as? [[[String: Any]]], wrapper.count == 1 else {
                throw RequestError.invalidReply
            }
            return wrapper[0]
        }
    }

    private static func call(_ method: String, _ parameters: [Any]) async throws -> Any {
        let id = UUID().uuidString
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "jsonrpc": "2.0", "id": id, "method": method, "params": parameters
        ])
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse,
              let reply = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              reply["id"] as? String == id else { throw RequestError.invalidReply }
        if let error = reply["error"] as? [String: Any] { throw rpcError(error) }
        guard (200..<300).contains(http.statusCode), let result = reply["result"] else { throw RequestError.invalidReply }
        return result
    }

    private static func rpcError(_ error: [String: Any]) -> RequestError {
        let reason = (error["message"] ?? error["faultString"]) as? String
        return reason == "Unauthorized" ? .message("RPC 密钥不匹配。请检查扩展设置。") : .rejected
    }

    private static func bytes(_ task: [String: Any], _ key: String) -> Double {
        Double(UInt64(task[key] as? String ?? "") ?? 0)
    }

    private static func isInDownloads(_ url: URL) -> Bool {
        url.resolvingSymlinksInPath().path.hasPrefix(downloadsFolder.path + "/")
    }

    private enum RequestError: Error {
        case invalidReply
        case rejected
        case message(String)
    }

    private enum TaskState: String {
        case active, waiting, paused, complete, removed, error

        var isQueued: Bool { self == .active || self == .waiting || self == .paused }
        var canRetry: Bool { self == .removed || self == .error }
        var canDelete: Bool { self == .complete || self == .removed }
    }

    private struct DownloadTask {
        let gid: String
        let state: TaskState
        let paths: [URL]
        let sources: [String]
        let name: String
        let total: Double
        let completed: Double
        let speed: Double

        init?(_ task: [String: Any]) {
            guard let gid = task["gid"] as? String,
                  let rawState = task["status"] as? String, let state = TaskState(rawValue: rawState) else { return nil }
            self.gid = gid
            self.state = state
            let files = Self.selectedFiles(in: task)
            paths = Self.paths(in: task)
            let uris = files.first?["uris"] as? [[String: Any]] ?? []
            sources = files.count == 1 ? uris.compactMap { entry in
                guard let uri = entry["uri"] as? String, let url = URL(string: uri),
                      let scheme = url.scheme?.lowercased(), ["http", "https", "ftp", "sftp"].contains(scheme),
                      url.host != nil else { return nil }
                return uri
            } : []
            let torrent = task["bittorrent"] as? [String: Any]
            let torrentInfo = torrent?["info"] as? [String: Any]
            if let torrentName = torrentInfo?["name"] as? String, !torrentName.isEmpty {
                name = torrentName
            } else if let path = paths.first {
                name = path.lastPathComponent
            } else if let uri = uris.first?["uri"] as? String, let url = URL(string: uri), let host = url.host {
                name = url.lastPathComponent.isEmpty || url.lastPathComponent == "/" ? host : url.lastPathComponent
            } else {
                name = "未命名任务"
            }
            total = bytes(task, "totalLength")
            completed = bytes(task, "completedLength")
            speed = bytes(task, "downloadSpeed")
        }

        var summary: [String: Any] {
            [
                "gid": gid, "name": name, "state": state.rawValue,
                "total": total, "completed": completed, "speed": speed,
                "canReveal": state == .complete && !paths.isEmpty,
                "canRetry": state.canRetry && !sources.isEmpty,
                "canTrash": state.canDelete && !paths.isEmpty && paths.allSatisfy { isInDownloads($0) }
            ]
        }

        static func paths(in task: [String: Any]) -> [URL] {
            selectedFiles(in: task).compactMap { file in
                guard let path = file["path"] as? String, path.hasPrefix("/"), path != "/" else { return nil }
                return URL(fileURLWithPath: path).standardizedFileURL
            }
        }

        private static func selectedFiles(in task: [String: Any]) -> [[String: Any]] {
            let files = task["files"] as? [[String: Any]] ?? []
            return files.filter { ($0["selected"] as? String) != "false" }
        }
    }
}

private func downloadURL(_ rawURL: String?) -> URL? {
    guard let rawURL,
          let components = URLComponents(string: rawURL.trimmingCharacters(in: .whitespacesAndNewlines)),
          let scheme = components.scheme?.lowercased(), ["http", "https"].contains(scheme),
          let host = components.host, !host.isEmpty,
          components.user == nil, components.password == nil else { return nil }
    return components.url
}

private final class SizeProbeRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        guard let url = downloadURL(request.url?.absoluteString),
              !(response.url?.scheme?.lowercased() == "https" && url.scheme?.lowercased() == "http"),
              var probe = task.originalRequest else {
            completionHandler(nil)
            return
        }
        // Preserve HEAD or the one-byte Range across CDN redirects.
        probe.url = url
        completionHandler(probe)
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
