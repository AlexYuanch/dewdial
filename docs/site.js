import { channels, TrendPlot } from "./chart.js";

const el = (id) => document.getElementById(id);
const PERIOD = 2000;
const WINDOW = 24;
const DEVICE = "room1-env01";
const BASE = "building/room1/" + DEVICE + "/";
const motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
const finePointer = matchMedia("(hover: hover) and (pointer: fine)");
const samples = [];
let channel = "temp";
let selected = null;
let sequence = 0;
let sampling = true;
let deviceOn = false;
let manualReduce = false;
let timer;
let dialAnimation = 0;
let displayedChannel;
let trace;
let packetKey = "command";
let trackPacket = true;

const reducedMotion = () => motionQuery.matches || manualReduce;
const sampleId = (seq) => "#" + String(seq).padStart(4, "0");
const prettyTime = (ts) => ts.slice(11, 19) + " UTC";
const plot = new TrendPlot(el("plot"), inspect, reducedMotion);

function makeSample(time) {
  const seq = ++sequence;
  const temperature = 24 + 0.9 * Math.sin(seq / 3) + (Math.random() - 0.5) * 0.5;
  const humidity = 51 + 3 * Math.cos(seq / 4) + (Math.random() - 0.5) * 1.4;
  return {
    seq, on: deviceOn,
    temperature_c: Math.round(temperature * 10) / 10,
    humidity_pct: Math.round(humidity * 10) / 10,
    device_id: DEVICE, ts: new Date(time).toISOString(),
  };
}

function renderDial() {
  const config = channels[channel];
  const latest = samples[samples.length - 1];
  const target = latest[config.field];
  const field = el("dial-value");
  const from = Number.parseFloat(field.textContent);
  cancelAnimationFrame(dialAnimation);
  el("dial-unit").textContent = config.unit;
  el("lens").setAttribute("aria-label", "当前" + config.label + "表盘，点击切换通道");
  const ratio = (target - config.min) / (config.max - config.min);
  el("lens").style.setProperty("--angle", (-135 + 270 * ratio) + "deg");
  if (displayedChannel !== channel || !Number.isFinite(from) || reducedMotion() || document.hidden) {
    field.textContent = target.toFixed(1);
    if (displayedChannel && displayedChannel !== channel && !reducedMotion()) {
      field.animate([{ opacity: 0.3, translate: "0 4px" }, { opacity: 1, translate: "0 0" }], 220);
    }
  } else {
    const start = performance.now();
    const update = (now) => {
      const t = Math.min(1, (now - start) / 340);
      field.textContent = (from + (target - from) * (1 - (1 - t) ** 2)).toFixed(1);
      if (t < 1) dialAnimation = requestAnimationFrame(update);
    };
    dialAnimation = requestAnimationFrame(update);
  }
  displayedChannel = channel;
}

function renderPlot(previousFirst = null) {
  if (selected !== null && selected < samples[0].seq) selected = samples[0].seq;
  const index = selected === null ? samples.length - 1 : samples.findIndex((s) => s.seq === selected);
  const point = samples[index];
  el("card-temp").textContent = point.temperature_c.toFixed(1);
  el("card-rh").textContent = point.humidity_pct.toFixed(1);
  el("plot-label").textContent = channels[channel].label + " · " + channels[channel].unit;
  el("view-mode").textContent = selected === null ? "跟随最新样本" : sampleId(point.seq) + " · " + prettyTime(point.ts);
  el("follow").disabled = selected === null;
  const slider = el("scrubber");
  slider.max = String(samples.length - 1);
  slider.value = String(index);
  slider.setAttribute("aria-valuetext", sampleId(point.seq) + "，温度 " + point.temperature_c + " 摄氏度，相对湿度 " + point.humidity_pct + "%");
  plot.update(samples, channel, selected, previousFirst);
}

function inspect(index) {
  if (!samples[index]) return;
  selected = index === samples.length - 1 ? null : samples[index].seq;
  renderPlot();
}

function setChannel(next) {
  channel = next;
  document.body.dataset.channel = channel;
  for (const button of document.querySelectorAll("button[data-channel]")) {
    button.setAttribute("aria-pressed", String(button.dataset.channel === channel));
  }
  renderDial();
  renderPlot();
}

function activeSample() {
  const old = samples.shift();
  const point = makeSample(Date.now());
  samples.push(point);
  el("sample-id").textContent = sampleId(point.seq);
  renderDial();
  renderPlot(old);
  if (!reducedMotion()) el("lens").classList.add("sample");
  if (trace && trace.event && !trace.telemetry && trace.target === point.on) {
    trace.telemetry = { topic: BASE + "telemetry", payload: point };
    if (trackPacket) packetKey = "telemetry";
    renderTrace();
  }
}

function scheduleSamples() {
  clearInterval(timer);
  if (sampling && !document.hidden) timer = setInterval(activeSample, PERIOD);
}

function setSampling(on) {
  sampling = on;
  document.body.classList.toggle("is-paused", !on);
  el("pause").setAttribute("aria-pressed", String(!on));
  el("pause-label").textContent = on ? "暂停采样" : "继续采样";
  el("hero-status").textContent = on ? "浏览器模拟采样" : "模拟采样已暂停";
  scheduleSamples();
  renderTrace();
}

function renderTrace() {
  const waiting = Boolean(trace && !trace.event);
  document.body.classList.toggle("device-on", deviceOn);
  el("device-switch").disabled = waiting;
  el("device-switch").setAttribute("aria-checked", String(deviceOn));
  el("device-state").textContent = deviceOn ? "设备已打开" : "设备已关闭";
  el("strip-switch").textContent = deviceOn ? "已打开" : "已关闭";
  let status = "等待开关指令";
  if (trace) {
    if (waiting) status = "指令已发出，等待回执";
    else if (trace.telemetry) status = "已通过采样 " + sampleId(trace.telemetry.payload.seq) + " 核对设备状态";
    else status = sampling ? "设备已确认，等待下一次采样" : "设备已确认，恢复采样后可核对状态";
  }
  el("control-status").textContent = status;
  el("resume-flow").hidden = !(trace && trace.event && !trace.telemetry && !sampling);
  for (const button of document.querySelectorAll("[data-step]")) {
    const key = button.dataset.step;
    const received = Boolean(trace && trace[key]);
    button.disabled = !received;
    button.classList.toggle("received", received);
    const inFlight = (key === "command" && waiting) || (key === "event" && received && !trace.telemetry && sampling);
    button.classList.toggle("in-flight", Boolean(inFlight));
    button.classList.toggle("path-done", Boolean(trace && ((key === "command" && trace.event) || (key === "event" && trace.telemetry))));
    button.setAttribute("aria-pressed", String(received && packetKey === key));
  }
  if (!trace) return;
  const packet = trace[packetKey];
  el("packet-title").textContent = packetKey + (packetKey === "telemetry" ? " · " + sampleId(packet.payload.seq) : " · " + trace.id);
  el("packet-data").textContent = JSON.stringify(packet, null, 2);
}

function sendCommand() {
  if (trace && !trace.event) return;
  const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
  const target = !deviceOn;
  const command = { topic: BASE + "command", payload: {
    request_id: id, on: target, device_id: DEVICE, ts: new Date().toISOString(),
  } };
  const current = { id, target, command };
  trace = current;
  packetKey = "command";
  trackPacket = true;
  renderTrace();
  setTimeout(() => {
    deviceOn = target;
    current.event = { topic: BASE + "event", payload: {
      request_id: id, event: "switch_applied", on: target, device_id: DEVICE, ts: new Date().toISOString(),
    } };
    if (trackPacket) packetKey = "event";
    renderTrace();
  }, 720);
}

function applyMotion() {
  const reduced = reducedMotion();
  document.documentElement.classList.toggle("reduce-motion", reduced);
  el("motion").setAttribute("aria-pressed", String(reduced));
  el("motion").textContent = motionQuery.matches ? "已按系统减少动画" : manualReduce ? "恢复动画" : "减少动画";
  el("motion").disabled = motionQuery.matches;
  if (reduced) {
    el("overview").style.removeProperty("--pan-x");
    el("overview").style.removeProperty("--pan-y");
    el("lens").classList.remove("sample");
  }
  if (samples.length) {
    renderDial();
    renderPlot();
  }
}

for (const button of document.querySelectorAll("button[data-channel]")) {
  button.addEventListener("click", () => setChannel(button.dataset.channel));
}
el("lens").addEventListener("click", () => setChannel(channel === "temp" ? "rh" : "temp"));
el("lens").addEventListener("animationend", (event) => {
  if (event.animationName === "wave") el("lens").classList.remove("sample");
});
el("scrubber").addEventListener("input", (event) => inspect(Number(event.target.value)));
el("follow").addEventListener("click", () => inspect(samples.length - 1));
el("pause").addEventListener("click", () => setSampling(!sampling));
el("resume-flow").addEventListener("click", () => setSampling(true));
el("device-switch").addEventListener("click", sendCommand);
for (const button of document.querySelectorAll("[data-step]")) {
  button.addEventListener("click", () => {
    packetKey = button.dataset.step;
    trackPacket = false;
    renderTrace();
  });
}
el("motion").addEventListener("click", () => { manualReduce = !manualReduce; applyMotion(); });
motionQuery.addEventListener("change", applyMotion);
document.addEventListener("visibilitychange", scheduleSamples);

let copiedTimer;
el("copy-command").addEventListener("click", async () => {
  const button = el("copy-command");
  try {
    await navigator.clipboard.writeText(el("run-command").textContent);
    button.textContent = "已复制";
  } catch {
    const range = document.createRange();
    range.selectNodeContents(el("run-command"));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    button.textContent = "已选中";
  }
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => { button.textContent = "复制"; }, 1800);
});

const hero = el("overview");
const stage = document.querySelector(".optical-stage");
const photo = document.querySelector(".hero-photo");
function alignLens() {
  const frame = stage.getBoundingClientRect();
  const image = photo.getBoundingClientRect();
  const pos = getComputedStyle(photo);
  const cover = Math.max(image.width / 1672, image.height / 941);
  const width = 1672 * cover, height = 941 * cover;
  const cx = image.left - frame.left + (image.width - width) * parseFloat(pos.backgroundPositionX) / 100 + width * 0.79;
  const cy = image.top - frame.top + (image.height - height) * parseFloat(pos.backgroundPositionY) / 100 + height * 0.413;
  const edge = el("lens").offsetWidth / 2 + 5;
  stage.style.setProperty("--lens-x", Math.max(edge, Math.min(frame.width - edge, cx)) + "px");
  stage.style.setProperty("--lens-y", Math.max(edge, Math.min(frame.height - edge, cy)) + "px");
}
new ResizeObserver(alignLens).observe(stage);
hero.addEventListener("pointermove", (event) => {
  if (reducedMotion() || !sampling || !finePointer.matches) return;
  const bounds = hero.getBoundingClientRect();
  hero.style.setProperty("--pan-x", (event.clientX - bounds.left - bounds.width / 2) * 0.009 + "px");
  hero.style.setProperty("--pan-y", (event.clientY - bounds.top - bounds.height / 2) * 0.014 + "px");
});
hero.addEventListener("pointerleave", () => {
  hero.style.removeProperty("--pan-x");
  hero.style.removeProperty("--pan-y");
});

const entering = new IntersectionObserver((entries) => {
  for (const entry of entries) if (entry.isIntersecting) {
    entry.target.classList.add("visible");
    entering.unobserve(entry.target);
  }
}, { threshold: 0.08 });
document.querySelectorAll(".enter").forEach((section) => entering.observe(section));

const navLinks = Array.from(document.querySelectorAll(".nav-section"));
const sections = navLinks.map((a) => document.querySelector(a.hash));
let scrollFrame = 0;
function showProgress() {
  scrollFrame = 0;
  const distance = document.documentElement.scrollHeight - innerHeight;
  const fraction = distance > 0 ? Math.max(0, Math.min(1, scrollY / distance)) : 0;
  document.documentElement.style.setProperty("--scrolled", fraction);
  sections.forEach((section, i) => {
    const box = section.getBoundingClientRect();
    if (box.top < innerHeight / 2 && box.bottom > innerHeight / 2) navLinks[i].setAttribute("aria-current", "location");
    else navLinks[i].removeAttribute("aria-current");
  });
}
window.addEventListener("scroll", () => {
  if (!scrollFrame) scrollFrame = requestAnimationFrame(showProgress);
}, { passive: true });

const start = Date.now() - (WINDOW - 1) * PERIOD;
for (let i = 0; i < WINDOW; i++) samples.push(makeSample(start + i * PERIOD));
el("sample-id").textContent = sampleId(sequence);
setChannel("temp");
applyMotion();
renderTrace();
scheduleSamples();
showProgress();
