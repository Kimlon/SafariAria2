"use strict";

const downloadPath = /\.(?:7z|bz2|deb|dmg|exe|gz|iso|msi|pkg|rar|rpm|tar|tgz|xz|zip|zst)$/i;
const pendingLinks = new WeakSet();
let interceptLinks = false;
let notice;
let noticeTimer;

browser.storage.local.get({ interceptLinks: false }).then((settings) => {
    interceptLinks = settings.interceptLinks === true;
}).catch(() => {});

browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.interceptLinks) {
        interceptLinks = changes.interceptLinks.newValue === true;
    }
});

function showNotice(message) {
    if (!document.documentElement) {
        return;
    }
    if (!notice) {
        notice = document.createElement("p");
        notice.setAttribute("data-local-aria2-notice", "");
        notice.setAttribute("role", "status");
        document.documentElement.append(notice);
    }
    notice.textContent = message;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
        notice.remove();
        notice = undefined;
    }, 4400);
}

browser.runtime.onMessage.addListener((message) => {
    if (message?.type === "aria2-notice" && typeof message.message === "string") {
        showNotice(message.message);
    }
});

window.addEventListener("click", async (event) => {
    if (!interceptLinks || !event.isTrusted || event.defaultPrevented || event.button !== 0 ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
    }

    const link = event.composedPath().find((element) =>
        element instanceof HTMLAnchorElement && element.hasAttribute("href")
    );
    if (!link || !["http:", "https:"].includes(link.protocol) || link.username || link.password) {
        return;
    }

    const target = link.target || document.querySelector("base[target]")?.target || "_self";
    const download = link.getAttribute("download");
    if (target.toLowerCase() !== "_self" || (download === null && !downloadPath.test(link.pathname))) {
        return;
    }

    event.preventDefault();
    if (pendingLinks.has(link)) {
        return;
    }
    pendingLinks.add(link);
    const url = link.href;
    try {
        const reply = await browser.runtime.sendMessage({ type: "aria2-download", url });
        if (reply?.status === "accepted") {
            showNotice("已加入 aria2 下载队列。");
        } else if (reply?.status === "unavailable" || reply?.status === "rejected") {
            showNotice("aria2 未接收任务，已交回 Safari。");
            const fallback = document.createElement("a");
            fallback.href = url;
            fallback.target = "_self";
            if (download !== null) {
                fallback.setAttribute("download", download);
            }
            fallback.click();
        } else {
            showNotice("发送结果未确认，请先检查 aria2 队列。");
        }
    } catch {
        showNotice("发送结果未确认，请先检查 aria2 队列。");
    } finally {
        pendingLinks.delete(link);
    }
});
