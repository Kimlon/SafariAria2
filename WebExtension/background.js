"use strict";

const applicationID = "com.kleinmoretti.LocalAria2";
const menuID = "download-with-local-aria2";
const toolbarAlarm = "local-aria2-progress";
const taskActions = new Set(["reveal", "cancel", "retry", "deleteRecord", "deleteWithFiles"]);
const pendingActions = new Set();
let updatingToolbar = false;
let toolbarTimer;
let toolbarState;
let iconImage;
const mackedDownloadRule = {
    id: 1,
    priority: 1,
    action: {
        type: "redirect",
        redirect: { regexSubstitution: browser.runtime.getURL("handoff.html") + "#\\0" }
    },
    condition: {
        regexFilter: "^https://dl\\.macked\\.site/[^?#]+\\.dmg\\?sign=[^&#]+$",
        resourceTypes: ["main_frame"]
    }
};

async function updateMackedDownloadRule() {
    try {
        const { interceptLinks } = await browser.storage.local.get({ interceptLinks: false });
        await browser.declarativeNetRequest.updateDynamicRules({
            removeRuleIds: [mackedDownloadRule.id],
            addRules: interceptLinks === true ? [mackedDownloadRule] : []
        });
    } catch {
        console.warn("未能更新 macked.app 下载接管规则。");
    }
}

browser.runtime.onStartup.addListener(() => {
    updateMackedDownloadRule();
    updateToolbar();
});
browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") {
        return;
    }
    if (changes.interceptLinks) {
        updateMackedDownloadRule();
    }
    if (changes.lastMenuResult || changes.rpcSecret) {
        updateToolbar();
    }
});

async function requestAria2(command, url = "", gid = "") {
    try {
        const { rpcSecret } = await browser.storage.local.get({ rpcSecret: "" });
        const reply = await browser.runtime.sendNativeMessage(applicationID, {
            command,
            url,
            gid,
            secret: rpcSecret
        });
        if (reply && typeof reply.status === "string") {
            return reply;
        }
    } catch {
        // aria2 might have accepted the task before the reply failed.
        return { status: "unknown", message: "Safari 未收到本机应用的响应。" };
    }
    return { status: "unknown", message: "本机应用未返回有效的响应。" };
}

async function setProgressIcon(percent) {
    if (percent === null) {
        await browser.action.setIcon({ path: "icon.png" });
        return;
    }
    if (!iconImage) {
        iconImage = new Image();
        iconImage.src = browser.runtime.getURL("icon.png");
    }
    await iconImage.decode();
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const context = canvas.getContext("2d");
    context.drawImage(iconImage, 0, 0, 64, 64);
    context.fillStyle = "#16316a";
    context.fillRect(7, 51, 50, 8);
    context.fillStyle = "#ffffff";
    context.fillRect(percent < 0 ? 22 : 7, 51, percent < 0 ? 20 : 50 * percent / 100, 8);
    await browser.action.setIcon({ imageData: context.getImageData(0, 0, 64, 64) });
}

async function updateToolbar() {
    if (updatingToolbar) {
        return;
    }
    clearTimeout(toolbarTimer);
    updatingToolbar = true;
    let count = 0;
    try {
        const progress = await requestAria2("progress");
        count = progress.status === "progress" ? progress.count : 0;
        const percent = count > 0 ? progress.percent : null;
        let badge = "";
        let title = "本机 aria2";
        if (count > 0) {
            badge = percent < 0 ? "…" : percent + "%";
            title += " · " + count + " 项下载中" + (percent < 0 ? "" : " · " + badge);
        } else {
            const { lastMenuResult } = await browser.storage.local.get({ lastMenuResult: null });
            if (lastMenuResult) {
                badge = lastMenuResult.accepted ? "✓" : "!";
            }
        }
        const state = title + "|" + badge;
        if (toolbarState !== state) {
            await browser.action.setTitle({ title });
            await browser.action.setBadgeText({ text: badge });
            setProgressIcon(percent).catch(() => {});
            toolbarState = state;
        }
    } catch {
        // Retry on the next Safari alarm.
    } finally {
        updatingToolbar = false;
        if (count > 0) {
            toolbarTimer = setTimeout(updateToolbar, 2000);
        }
        await browser.alarms.create(toolbarAlarm, { delayInMinutes: 0.25 });
    }
}

browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === toolbarAlarm) {
        updateToolbar();
    }
});

browser.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type === "aria2-download" && typeof message.url === "string") {
        requestAria2("download", message.url).then((reply) => {
            respond(reply);
            if (reply.status === "accepted") {
                updateToolbar();
            }
        });
        return true;
    }
    if (message?.type === "aria2-check") {
        requestAria2("check").then(respond);
        return true;
    }
    if (sender.url !== browser.runtime.getURL("popup.html")) {
        return false;
    }
    if (message?.type === "aria2-tasks") {
        requestAria2("tasks").then(respond);
        return true;
    }
    if (message?.type === "aria2-task-action" && taskActions.has(message.action) && typeof message.gid === "string") {
        const { gid, action } = message;
        if (pendingActions.has(gid)) {
            respond({ status: "rejected", message: "该任务正在处理。" });
            return false;
        }
        pendingActions.add(gid);
        requestAria2(action, "", gid).then((reply) => {
            pendingActions.delete(gid);
            respond(reply);
            updateToolbar();
        });
        return true;
    }
    return false;
});

browser.runtime.onInstalled.addListener(async () => {
    updateToolbar();
    await updateMackedDownloadRule();
    await browser.contextMenus.removeAll();
    browser.contextMenus.create({
        id: menuID,
        title: "用本机 aria2 下载",
        contexts: ["link"],
        targetUrlPatterns: ["http://*/*", "https://*/*"]
    });
});

browser.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId !== menuID || !info.linkUrl) {
        return;
    }

    const reply = await requestAria2("download", info.linkUrl);
    const accepted = reply.status === "accepted";
    if (accepted) {
        updateToolbar();
    }
    const message = accepted ? "已加入 aria2 下载队列。" : reply.message;
    if (tab?.id !== undefined) {
        try {
            await browser.tabs.sendMessage(tab.id, { type: "aria2-notice", message });
            return;
        } catch {
            // Report in the popup when the page cannot receive content-script messages.
        }
    }
    await browser.storage.local.set({ lastMenuResult: { accepted, message } });
});
