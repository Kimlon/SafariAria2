"use strict";

const connection = document.getElementById("connection");
const checkButton = document.getElementById("check");
const downloadForm = document.getElementById("download-form");
const downloadURL = document.getElementById("download-url");
const sendButton = document.getElementById("send");
const feedback = document.getElementById("feedback");
const intercept = document.getElementById("intercept");
const thresholdForm = document.getElementById("threshold-form");
const threshold = document.getElementById("threshold");
const saveThreshold = document.getElementById("save-threshold");
const thresholdFeedback = document.getElementById("threshold-feedback");
const secretForm = document.getElementById("secret-form");
const rpcSecret = document.getElementById("rpc-secret");
const taskList = document.getElementById("tasks");
const historyList = document.getElementById("history");
const historyHeading = document.getElementById("history-heading");
const taskScroll = document.getElementById("task-scroll");
const taskTemplate = document.getElementById("task-row");
const tasksStatus = document.getElementById("tasks-status");
const taskFeedback = document.getElementById("task-feedback");
const removeForm = document.getElementById("remove-confirmation");
const removeName = document.getElementById("remove-name");
const removeFiles = document.getElementById("remove-files");
const removeFilesOption = document.getElementById("remove-files-option");
const removeFilesUnavailable = document.getElementById("remove-files-unavailable");
const keepRecord = document.getElementById("keep-record");
const confirmRemove = document.getElementById("confirm-remove");
const taskLabels = {
    active: "下载中",
    waiting: "排队中",
    paused: "已暂停",
    complete: "已完成",
    error: "下载失败",
    removed: "已取消"
};
const queuedStates = new Set(["active", "waiting", "paused"]);
const byteUnits = ["B", "KiB", "MiB", "GiB", "TiB"];
const byteNumber = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const taskRows = new Map();
const pendingTasks = new Set();
let tasksByGID = new Map();
let deletingGID;
let tasksTimer;
let readingTasks = false;

function formatBytes(bytes) {
    let unit = 0;
    while (bytes >= 1024 && unit < byteUnits.length - 1) {
        bytes /= 1024;
        unit += 1;
    }
    return byteNumber.format(bytes) + " " + byteUnits[unit];
}

function updateTaskRow(row, task) {
    const name = row.querySelector("span.task-name");
    const reveal = row.querySelector("[data-action=reveal]");
    if (name.textContent !== task.name) {
        name.textContent = task.name;
        name.title = task.name;
        reveal.textContent = task.name;
        reveal.title = "在 Finder 中显示 " + task.name;
    }
    name.hidden = task.canReveal;
    reveal.hidden = !task.canReveal;

    const taskState = row.querySelector(".task-state");
    const progress = row.querySelector("progress");
    const percent = task.total > 0 ? Math.min(100, Math.floor(task.completed / task.total * 100)) : null;
    progress.hidden = task.state !== "active" && (task.state !== "paused" || percent === null);
    if (!progress.hidden) {
        progress.setAttribute("aria-label", task.name + " 下载进度");
        if (percent === null) {
            progress.removeAttribute("value");
        } else {
            progress.value = percent;
        }
    }
    taskState.dataset.state = task.state;
    taskState.textContent = taskLabels[task.state] || "状态未知";
    if (!progress.hidden && percent !== null) {
        taskState.textContent += " " + percent + "%";
    }

    const metrics = [];
    if (task.state === "complete" && task.total > 0) {
        metrics.push(formatBytes(task.total));
    } else if (task.total > 0) {
        metrics.push(formatBytes(task.completed) + " / " + formatBytes(task.total));
    } else if (task.completed > 0) {
        metrics.push("已下载 " + formatBytes(task.completed));
    }
    if (task.state === "active") {
        metrics.push(formatBytes(task.speed) + "/s");
    }
    row.querySelector(".task-metrics").textContent = metrics.length ? " · " + metrics.join(" · ") : "";

    row.querySelector("[data-action=cancel]").hidden = !queuedStates.has(task.state);
    row.querySelector("[data-action=retry]").hidden = !task.canRetry;
    row.querySelector("[data-action=ask-delete]").hidden = task.state !== "removed" && task.state !== "complete";
    for (const button of row.querySelectorAll("button")) {
        button.disabled = pendingTasks.has(task.gid);
    }
}

function placeRows(list, tasks) {
    tasks.forEach((task, index) => {
        let row = taskRows.get(task.gid);
        if (!row) {
            row = taskTemplate.content.firstElementChild.cloneNode(true);
            row.dataset.gid = task.gid;
            taskRows.set(task.gid, row);
        }
        updateTaskRow(row, task);
        if (list.children[index] !== row) {
            list.insertBefore(row, list.children[index] || null);
        }
    });
}

function showTasks(tasks, message = "暂无下载任务。", error = false) {
    tasksByGID = new Map(tasks.map((task) => [task.gid, task]));
    for (const [gid, row] of taskRows) {
        if (!tasksByGID.has(gid)) {
            row.remove();
            taskRows.delete(gid);
        }
    }
    const queued = [];
    const history = [];
    for (const task of tasksByGID.values()) {
        (queuedStates.has(task.state) ? queued : history).push(task);
    }
    placeRows(taskList, queued);
    placeRows(historyList, history);
    historyHeading.hidden = history.length === 0;
    taskScroll.hidden = tasks.length === 0;
    tasksStatus.hidden = tasks.length > 0;
    if (tasksStatus.textContent !== message) {
        tasksStatus.textContent = message;
    }
    tasksStatus.dataset.state = error ? "error" : "";
    if (deletingGID && !tasksByGID.has(deletingGID) && !pendingTasks.has(deletingGID)) {
        closeRemoveForm();
    }
}

function openRemoveForm(task) {
    deletingGID = task.gid;
    removeName.textContent = task.name;
    removeFiles.checked = false;
    removeFilesOption.hidden = !task.canTrash;
    removeFilesUnavailable.hidden = task.canTrash;
    removeForm.hidden = false;
    keepRecord.focus();
}

function closeRemoveForm() {
    const button = taskRows.get(deletingGID)?.querySelector("[data-action=ask-delete]");
    deletingGID = undefined;
    removeForm.hidden = true;
    (button || document.getElementById("tasks-heading")).focus();
}

async function taskAction(gid, action) {
    if (pendingTasks.has(gid)) {
        return;
    }
    pendingTasks.add(gid);
    const row = taskRows.get(gid);
    for (const button of row?.querySelectorAll("button") || []) {
        button.disabled = true;
    }
    taskFeedback.hidden = true;
    try {
        const reply = await browser.runtime.sendMessage({ type: "aria2-task-action", gid, action });
        taskFeedback.textContent = reply?.message || "未能确认操作结果，请查看当前任务状态。";
        taskFeedback.dataset.state = reply?.status === "ok" ? "" : "error";
        taskFeedback.hidden = false;
        if (reply?.status === "ok" && gid === deletingGID) {
            closeRemoveForm();
        }
    } catch {
        taskFeedback.textContent = "未能确认操作结果，请查看当前任务状态。";
        taskFeedback.dataset.state = "error";
        taskFeedback.hidden = false;
    } finally {
        pendingTasks.delete(gid);
        for (const button of row?.querySelectorAll("button") || []) {
            button.disabled = false;
        }
        refreshTasks();
    }
}

taskScroll.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    const gid = button?.closest(".task")?.dataset.gid;
    const task = tasksByGID.get(gid);
    if (!task) {
        return;
    }
    if (button.dataset.action === "ask-delete") {
        openRemoveForm(task);
    } else {
        taskAction(gid, button.dataset.action);
    }
});

keepRecord.addEventListener("click", closeRemoveForm);
removeForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const task = tasksByGID.get(deletingGID);
    if (!task) {
        return;
    }
    confirmRemove.disabled = true;
    keepRecord.disabled = true;
    removeFiles.disabled = true;
    try {
        await taskAction(task.gid, removeFiles.checked && task.canTrash ? "deleteWithFiles" : "deleteRecord");
    } finally {
        confirmRemove.disabled = false;
        keepRecord.disabled = false;
        removeFiles.disabled = false;
    }
});

async function refreshTasks() {
    clearTimeout(tasksTimer);
    if (document.hidden || readingTasks) {
        return;
    }
    readingTasks = true;
    try {
        const reply = await browser.runtime.sendMessage({ type: "aria2-tasks" });
        if (reply?.status === "listed" && Array.isArray(reply.tasks)) {
            showTasks(reply.tasks);
        } else {
            showTasks([], reply?.message || "未能读取下载任务。", true);
        }
    } catch {
        showTasks([], "Safari 未收到本机应用的响应。", true);
    } finally {
        readingTasks = false;
        if (!document.hidden) {
            tasksTimer = setTimeout(refreshTasks, 2000);
        }
    }
}

document.addEventListener("visibilitychange", refreshTasks);
window.addEventListener("pagehide", () => clearTimeout(tasksTimer));

function setFeedback(message, error = false, output = feedback) {
    output.textContent = message;
    output.dataset.state = error ? "error" : "success";
    output.hidden = false;
}

async function checkConnection() {
    checkButton.disabled = true;
    connection.textContent = "正在检查连接…";
    connection.dataset.state = "";
    try {
        const reply = await browser.runtime.sendMessage({ type: "aria2-check" });
        if (reply?.status === "connected") {
            connection.textContent = "已连接 · " + reply.version;
            connection.dataset.state = "connected";
        } else {
            connection.textContent = reply?.message || "连接状态未知。";
            connection.dataset.state = "error";
        }
    } catch {
        connection.textContent = "Safari 未收到本机应用的响应。";
        connection.dataset.state = "error";
    } finally {
        checkButton.disabled = false;
    }
}

checkButton.addEventListener("click", checkConnection);

downloadForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    sendButton.disabled = true;
    feedback.hidden = true;
    try {
        const reply = await browser.runtime.sendMessage({
            type: "aria2-download",
            url: downloadURL.value.trim()
        });
        if (reply?.status === "accepted") {
            setFeedback("已加入 aria2 下载队列。");
            refreshTasks();
        } else {
            setFeedback(reply?.message || "发送结果未确认，请先检查 aria2 队列。", true);
        }
    } catch {
        setFeedback("发送结果未确认，请先检查 aria2 队列。", true);
    } finally {
        sendButton.disabled = false;
    }
});

intercept.addEventListener("change", async () => {
    try {
        await browser.storage.local.set({ interceptLinks: intercept.checked });
    } catch {
        intercept.checked = !intercept.checked;
        setFeedback("未能保存接管设置。", true);
    }
});

threshold.addEventListener("input", () => {
    thresholdFeedback.hidden = true;
});

thresholdForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!threshold.reportValidity()) {
        return;
    }
    const value = threshold.valueAsNumber;
    saveThreshold.disabled = true;
    try {
        await browser.storage.local.set({ downloadThresholdMiB: value });
        setFeedback("已保存为 " + value + " MiB。", false, thresholdFeedback);
    } catch {
        setFeedback("未能保存大小阈值，请重试。", true, thresholdFeedback);
    } finally {
        saveThreshold.disabled = false;
    }
});

secretForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
        await browser.storage.local.set({ rpcSecret: rpcSecret.value.trim() });
        refreshTasks();
        await checkConnection();
    } catch {
        setFeedback("未能保存 RPC 密钥。", true);
    }
});

async function initialize() {
    try {
        const settings = await browser.storage.local.get({
            interceptLinks: false,
            downloadThresholdMiB: null,
            rpcSecret: "",
            lastMenuResult: null
        });
        intercept.checked = settings.interceptLinks;
        intercept.disabled = false;
        const saved = settings.downloadThresholdMiB;
        if (Number.isSafeInteger(saved) && saved >= 0 && saved <= Number(threshold.max)) {
            threshold.value = saved;
        }
        threshold.disabled = false;
        saveThreshold.disabled = false;
        rpcSecret.value = settings.rpcSecret;
        if (settings.lastMenuResult) {
            const { accepted, message } = settings.lastMenuResult;
            setFeedback(message, !accepted);
            await browser.storage.local.remove("lastMenuResult");
        }
    } catch {
        setFeedback("未能读取扩展设置。", true);
    }
    await checkConnection();
}

initialize();
refreshTasks();
