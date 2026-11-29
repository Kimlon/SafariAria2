"use strict";

const statusLine = document.getElementById("status");
const useSafari = document.getElementById("use-safari");
const url = location.hash.slice(1);
const signedDownload = /^https:\/\/dl\.macked\.site\/[^?#]+\.dmg\?sign=[^&#]+$/i;

async function handoff() {
    if (!signedDownload.test(url)) {
        statusLine.textContent = "没有可发送的下载链接。";
        return;
    }

    // A reload should not enqueue the same download again.
    history.replaceState(null, "", location.pathname);
    const { interceptLinks } = await browser.storage.local.get({ interceptLinks: false });
    if (interceptLinks !== true) {
        statusLine.textContent = "自动接管已关闭。";
        useSafari.hidden = false;
        return;
    }

    const reply = await browser.runtime.sendMessage({ type: "aria2-download", url });
    if (reply?.status === "accepted") {
        statusLine.textContent = "已加入 aria2 下载队列。";
    } else if (reply?.status === "unavailable" || reply?.status === "rejected") {
        statusLine.textContent = reply.message || "aria2 未接收下载任务。";
        useSafari.hidden = false;
    } else {
        statusLine.textContent = "发送结果未确认，请先检查 aria2 队列。";
    }
}

useSafari.addEventListener("click", async () => {
    useSafari.disabled = true;
    try {
        const escapedURL = url.replace(/[.*+?^{}()|[\]\\$]/g, "\\$&");
        await browser.declarativeNetRequest.updateSessionRules({
            removeRuleIds: [2],
            addRules: [{
                id: 2,
                priority: 2,
                action: { type: "allow" },
                condition: {
                    regexFilter: "^" + escapedURL + "$",
                    isUrlFilterCaseSensitive: true,
                    resourceTypes: ["main_frame"]
                }
            }]
        });
        location.replace(url);
    } catch {
        statusLine.textContent = "未能交回 Safari。可关闭自动接管后重试。";
        useSafari.disabled = false;
    }
});

handoff().catch(() => {
    statusLine.textContent = "发送结果未确认，请先检查 aria2 队列。";
});
