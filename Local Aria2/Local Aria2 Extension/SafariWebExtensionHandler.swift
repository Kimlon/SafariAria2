import SafariServices

final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        guard let item = context.inputItems.first as? NSExtensionItem,
              let message = item.userInfo?[SFExtensionMessageKey] as? [String: String],
              let rawCommand = message["command"],
              let command = Aria2Command(rawValue: rawCommand) else {
            context.completeRequest(returningItems: nil)
            return
        }

        Task {
            let result = await Aria2RPC.send(
                command: command,
                url: message["url"],
                gid: message["gid"],
                secret: message["secret"] ?? "",
                thresholdBytes: message["thresholdBytes"]
            )
            let response = NSExtensionItem()
            response.userInfo = [SFExtensionMessageKey: result]
            context.completeRequest(returningItems: [response])
        }
    }
}
