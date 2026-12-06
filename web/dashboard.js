"use strict";

const el = (id) => document.getElementById(id);
const BASE = "building/room1/room1-env01/";
const CAPACITY = 24;
const ACK_TIMEOUT_MS = 10000;
const samples = [];
const events = [];
let cursor = 0;
let session = "";
let period = null;
let actual = null;
let connected = false;
let pending = null;

function setConnection(state, text) {
  connected = state === "live";
  el("connection").dataset.state = state;
  el("connection").textContent = text;
  updateControls();
}

function updateControls() {
  const busy = !connected || actual === null || pending !== null;
  el("open").disabled = busy || actual === true;
  el("close").disabled = busy || actual === false;
  el("switch").dataset.on = String(actual);
  el("switch").textContent = actual === null ? "等待设备" : actual ? "设备已打开" : "设备已关闭";
}

function svgNode(tag, attrs, label) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (label !== undefined) node.textContent = label;
  return node;
}

function drawChart(id, field, defaultMin, defaultMax) {
  const chart = el(id);
  const nodes = [];
  const left = 29, right = 458, top = 10, bottom = 76;
  const values = samples.map((s) => s[field]);
  const low = Math.min(defaultMin, ...values), high = Math.max(defaultMax, ...values);
  const y = (value) => bottom - (value - low) * (bottom - top) / (high - low);
  for (const v of [low, (high + low) / 2, high]) {
    nodes.push(svgNode("path", { d: "M" + left + " " + y(v) + "H" + right, class: "gridline" }));
    nodes.push(svgNode("text", { x: 0, y: y(v) + 3 }, String(Math.round(v * 10) / 10)));
  }
  if (samples.length) {
    const first = samples[0].seq, last = samples[samples.length - 1].seq;
    const span = Math.max(1, last - first);
    const x = (seq) => left + (seq - first) * (right - left) / span;
    const points = samples.map((s) => x(s.seq) + "," + y(s[field])).join(" ");
    nodes.push(svgNode("polygon", { points: left + "," + bottom + " " + points + " " + x(last) + "," + bottom, class: "area" }));
    nodes.push(svgNode("polyline", { points, class: "trace" }));
    nodes.push(svgNode("circle", { cx: x(last), cy: y(values[values.length - 1]), r: 3.4, class: "dot" }));
    for (const seq of new Set([first, last])) {
      nodes.push(svgNode("text", { x: x(seq), y: 97, "text-anchor": "middle" }, "#" + seq));
    }
  }
  chart.replaceChildren(...nodes);
}

function renderSamples() {
  const latest = samples[samples.length - 1];
  el("temp").textContent = latest ? latest.temperature_c.toFixed(1) : "—";
  el("rh").textContent = latest ? latest.humidity_pct.toFixed(1) : "—";
  el("sequence").textContent = latest ? "#" + latest.seq : "—";
  el("cadence").textContent = (period ? "每 " + period + " 秒采样 · " : "") + "最近 " + samples.length + " 个样本";
  drawChart("temperature", "temperature_c", 22, 26);
  drawChart("humidity", "humidity_pct", 46, 56);
}

function renderEvents() {
  const rows = events.map((event) => {
    const li = document.createElement("li");
    const state = document.createElement("strong");
    const id = document.createElement("code");
    const time = document.createElement("time");
    state.textContent = event.on ? "已打开" : "已关闭";
    id.textContent = event.request_id;
    time.dateTime = event.ts;
    const instant = new Date(event.ts);
    time.textContent = Number.isNaN(instant.getTime()) ? "—" : instant.toISOString().slice(11, 19) + " UTC";
    li.append(state, id, time);
    return li;
  });
  if (!rows.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "暂无开关事件";
    rows.push(empty);
  }
  el("history").replaceChildren(...rows);
}

function finishRequest(message) {
  if (pending) clearTimeout(pending.timer);
  pending = null;
  el("receipt").textContent = message;
  updateControls();
}

function resetSession() {
  cursor = 0;
  period = null;
  actual = null;
  samples.length = 0;
  events.length = 0;
  el("device").textContent = "等待设备元数据";
  finishRequest("等待控制回执");
  renderSamples();
  renderEvents();
}

function receive(message) {
  const payload = message.payload;
  switch (message.topic.slice(BASE.length)) {
    case "metadata": {
      const models = { "sim-th-v1": "Python 模拟设备", "arkts-th-v1": "HarmonyOS 模拟设备" };
      el("device").textContent = [payload.location, payload.device_id, models[payload.model] || payload.model].join("  /  ");
      period = payload.period_s;
      break;
    }
    case "telemetry":
      if (samples.length && payload.seq <= samples[samples.length - 1].seq) samples.length = 0;
      samples.push(payload);
      if (samples.length > CAPACITY) samples.shift();
      actual = payload.on;
      break;
    case "event":
      actual = payload.on;
      events.unshift(payload);
      if (events.length > 5) events.pop();
      if (pending && pending.id === payload.request_id) finishRequest("设备已确认 · " + payload.request_id);
      break;
  }
}

async function control(on) {
  if (pending) return;
  const request = { id: null, timer: null };
  pending = request;
  request.timer = setTimeout(() => {
    if (pending === request) finishRequest("确认超时，可重试。最近设备事件会继续更新。");
  }, ACK_TIMEOUT_MS);
  el("receipt").textContent = "正在下发指令";
  updateControls();
  try {
    const response = await fetch("/control", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on }),
    });
    if (!response.ok) throw new Error("Control failed");
    const command = (await response.json()).payload;
    if (pending !== request) return;
    request.id = command.request_id;
    if (events.some((e) => e.request_id === request.id)) finishRequest("设备已确认 · " + request.id);
    else el("receipt").textContent = "等待设备确认 · " + request.id;
  } catch {
    if (pending === request) finishRequest("指令发送失败，可重试。");
  }
}

async function subscribe() {
  while (true) {
    const query = new URLSearchParams({ after: String(cursor), session });
    for (const topic of ["metadata", "telemetry", "event"]) query.append("topic", BASE + topic);
    try {
      const response = await fetch("/subscribe?" + query);
      if (!response.ok) throw new Error("Subscription failed");
      const batch = await response.json();
      const nextSession = response.headers.get("X-DewDial-Session") || "";
      if (session && session !== nextSession) resetSession();
      session = nextSession;
      for (const message of batch) {
        receive(message);
        cursor = message.id;
      }
      if (batch.length) {
        renderSamples();
        renderEvents();
      }
      setConnection("live", "已连接本地平台");
    } catch {
      setConnection("retry", "连接中断，正在重试");
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

el("open").addEventListener("click", () => control(true));
el("close").addEventListener("click", () => control(false));
renderSamples();
subscribe();
