export const channels = {
  temp: { label: "Temperature", zhLabel: "温度", unit: "°C", field: "temperature_c", min: 22, max: 26, color: "#a34c2c" },
  rh: { label: "Relative humidity", zhLabel: "相对湿度", unit: "%RH", field: "humidity_pct", min: 46, max: 56, color: "#23705a" },
};

export class TrendPlot {
  constructor(canvas, pickSample, reducedMotion) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.reducedMotion = reducedMotion;
    this.samples = [];
    this.frame = 0;
    this.visible = true;
    const surface = canvas.parentElement;

    const pick = (event) => {
      const rect = canvas.getBoundingClientRect();
      const pos = (event.clientX - rect.left - this.left) / this.width;
      const index = Math.round(pos * (this.samples.length - 1));
      pickSample(Math.max(0, Math.min(this.samples.length - 1, index)));
    };
    surface.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !this.width) return;
      surface.setPointerCapture(event.pointerId);
      pick(event);
    });
    surface.addEventListener("pointermove", (event) => {
      if (surface.hasPointerCapture(event.pointerId)) pick(event);
    });
    new ResizeObserver(() => this.paint()).observe(canvas);
    new IntersectionObserver(([entry]) => {
      this.visible = entry.isIntersecting;
      if (this.visible) this.paint();
    }).observe(canvas);
  }

  update(samples, channel, selected, previousFirst = null) {
    this.samples = samples;
    this.channel = channels[channel];
    this.selected = selected;
    this.previous = this.reducedMotion() ? null : previousFirst;
    this.started = performance.now();
    this.paint();
  }

  paint() {
    cancelAnimationFrame(this.frame);
    if (!this.samples.length || !this.visible || !this.ctx) return;
    const { canvas, ctx, channel, samples } = this;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const left = 26, right = width - 22, top = 17, bottom = height - 27;
    this.left = left;
    this.width = right - left;
    const y = (value) => bottom - (value - channel.min) / (channel.max - channel.min) * (bottom - top);

    ctx.font = '11px ui-monospace, "SFMono-Regular", Consolas, monospace';
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.lineWidth = 1;
    for (let i = 0; i < 5; i++) {
      const value = channel.min + i * (channel.max - channel.min) / 4;
      const at = y(value);
      ctx.strokeStyle = "#ced4c5";
      ctx.setLineDash([3, 5]);
      ctx.beginPath();
      ctx.moveTo(left, at);
      ctx.lineTo(right, at);
      ctx.stroke();
      if (i % 2 === 0) {
        ctx.fillStyle = "#536350";
        ctx.fillText(String(value), 0, at);
      }
    }
    ctx.setLineDash([]);
    const elapsed = (performance.now() - this.started) / 480;
    const slide = this.previous && !this.reducedMotion() ? Math.min(1, elapsed) : 1;
    const easing = 1 - (1 - slide) ** 3;
    const rolling = this.previous && slide < 1;
    const points = rolling ? [this.previous, ...samples] : samples;
    const span = Math.max(1, samples.length - 1);
    const x = (index) => left + (index - (rolling ? easing : 0)) * this.width / span;

    ctx.save();
    ctx.beginPath();
    ctx.rect(left - 4, top - 6, this.width + 8, bottom - top + 13);
    ctx.clip();
    const line = new Path2D();
    points.forEach((s, i) => {
      if (i === 0) line.moveTo(x(i), y(s[channel.field]));
      else line.lineTo(x(i), y(s[channel.field]));
    });
    const area = new Path2D(line);
    area.lineTo(x(points.length - 1), bottom);
    area.lineTo(x(0), bottom);
    area.closePath();
    const fill = ctx.createLinearGradient(0, top, 0, bottom);
    fill.addColorStop(0, channel.color + "38");
    fill.addColorStop(1, channel.color + "03");
    ctx.fillStyle = fill;
    ctx.fill(area);
    ctx.lineWidth = 2.6;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = channel.color;
    ctx.stroke(line);
    const i = this.selected === null ? points.length - 1 : points.findIndex((s) => s.seq === this.selected);
    if (i >= 0) {
      const cx = x(i), cy = y(points[i][channel.field]);
      ctx.strokeStyle = channel.color + "96";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(cx, top);
      ctx.lineTo(cx, bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = channel.color + "30";
      ctx.beginPath();
      ctx.arc(cx, cy, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = channel.color;
      ctx.beginPath();
      ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    ctx.fillStyle = "#536350";
    ctx.textBaseline = "bottom";
    for (const index of [0, Math.round(span / 2), samples.length - 1]) {
      ctx.textAlign = index === 0 ? "left" : index === samples.length - 1 ? "right" : "center";
      ctx.fillText("#" + samples[index].seq, left + index * this.width / span, height - 3);
    }
    if (rolling) this.frame = requestAnimationFrame(() => this.paint());
    else this.previous = null;
  }
}
