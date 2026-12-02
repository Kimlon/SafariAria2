"use strict";

const statusLine = document.getElementById("status");
const useSafari = document.getElementById("use-safari");
const url = location.hash.slice(1);
const signedDownload = /^https:\/\/dl\.macked\.site\/[^?#]+\.dmg\?sign=[^&#]+$/i;

async function continueInSafari() {
    useSafari.disabled = true;
    let reply;
    try {
        reply = await browser.runtime.sendMessage({ type: "aria2-allow-native", url });
    } catch {
        // Leave the button available when the background page cannot be reached.
    }
    if (reply?.status === "native") {
        location.replace(url);
        return;
    }
    statusLine.textContent = "未能交回 Safari。可重试，或关闭自动接管后重新下载。";
    useSafari.hidden = false;
    useSafari.disabled = false;
}

async function handoff() {
    if (!signedDownload.test(url)) {
        statusLine.textContent = "没有可发送的下载链接。";
        return;
    }

    // A reload should not enqueue the same download again.
    history.replaceState(null, "", location.pathname);
    const { interceptLinks } = await browser.storage.local.get({ interceptLinks: false });
    if (interceptLinks !== true) {
        await continueInSafari();
        return;
    }

    const reply = await browser.runtime.sendMessage({ type: "aria2-auto-download", url });
    if (reply?.status === "accepted") {
        statusLine.textContent = "已加入 aria2 下载队列。";
    } else if (reply?.status === "native") {
        location.replace(url);
    } else if (reply?.status === "nativeBlocked") {
        statusLine.textContent = "未能交回 Safari，请重试。";
        useSafari.hidden = false;
    } else {
        statusLine.textContent = "发送结果未确认，请先检查 aria2 队列。";
    }
}

useSafari.addEventListener("click", continueInSafari);

handoff().catch(() => {
    statusLine.textContent = "发送结果未确认，请先检查 aria2 队列。";
});
