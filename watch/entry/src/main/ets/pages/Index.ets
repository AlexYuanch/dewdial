import { deviceInfo } from '@kit.BasicServicesKit';
import { http } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const ORIGIN: string = 'http://127.0.0.1:18765';
const DEVICE: string = 'room1-env01';
const BASE: string = 'building/room1/' + DEVICE + '/';
const INTERVAL: number = 2000;

interface Payload {
  device_id: string;
  ts: string;
  model?: string;
  location?: string;
  period_s?: number;
  seq?: number;
  temperature_c?: number;
  humidity_pct?: number;
  on?: boolean;
  request_id?: string;
  event?: string;
}
interface Publication { topic: string; payload: Payload; }
interface Message { id: number; topic: string; payload: Payload; }
interface Target { on: boolean; }

async function request(path: string, body: string = ''): Promise<string> {
  const client = http.createHttp();
  try {
    const res = await client.request(ORIGIN + path, {
      method: body ? http.RequestMethod.POST : http.RequestMethod.GET,
      header: { 'Content-Type': 'application/json' },
      extraData: body,
      expectDataType: http.HttpDataType.STRING,
      connectTimeout: 3000,
      readTimeout: 12000
    });
    if (res.responseCode < 200 || res.responseCode >= 300) {
      throw new Error('HTTP ' + res.responseCode);
    }
    return res.result as string;
  } finally {
    client.destroy();
  }
}
async function publish(topic: string, payload: Payload): Promise<Message> {
  const data: Publication = { topic: topic, payload: payload };
  return JSON.parse(await request('/publish', JSON.stringify(data))) as Message;
}
function now(): string { return new Date().toISOString(); }

@Entry
@Component
struct Index {
  @State samples: Payload[] = [];
  @State observedOn: boolean = false;
  @State ready: boolean = false;
  @State pending: boolean = false;
  @State receipt: string = '尚无执行回执';
  @State status: string = '正在连接本地平台';
  @State locationName: string = '等待设备元数据';
  @State controlPage: boolean = false;
  private smallScreen: boolean = deviceInfo.deviceType === 'wearable';
  private timer: number = -1;
  private active: number = 0;
  private deviceOn: boolean = false;
  private seq: number = 0;
  private expectedId: string = '';
  private ackId: string = '';
  private sampling: boolean = false;

  aboutToAppear(): void { this.start(++this.active); }
  aboutToDisappear(): void {
    this.active++;
    clearInterval(this.timer);
  }

  private async start(run: number): Promise<void> {
    clearInterval(this.timer);
    this.ready = false;
    this.samples = [];
    this.seq = 0;
    this.deviceOn = false;
    this.observedOn = false;
    this.receipt = '尚无执行回执';
    this.pending = false;
    this.expectedId = '';
    this.ackId = '';
    this.status = '正在连接本地平台';
    try {
      const meta = await publish('metadata', { device_id: DEVICE, ts: now(), model: 'arkts-th-v1',
        location: '演示房间', period_s: INTERVAL / 1000 });
      if (run !== this.active) { return; }
      this.subscribe(run, meta.id - 1);
      this.takeSample(run);
      this.timer = setInterval(() => { this.takeSample(run); }, INTERVAL);
    } catch {
      if (run === this.active) { this.status = '无法连接平台，请检查端口转发后重新连接'; }
    }
  }

  private async takeSample(run: number): Promise<void> {
    if (this.sampling || run !== this.active) { return; }
    this.sampling = true;
    const n = ++this.seq;
    const temp = 24 + 0.9 * Math.sin(n / 3) + (Math.random() - 0.5) * 0.5;
    const rh = 51 + 3 * Math.cos(n / 4) + (Math.random() - 0.5) * 1.4;
    try {
      await publish('telemetry', { device_id: DEVICE, ts: now(), seq: n,
        temperature_c: Math.round(temp * 10) / 10, humidity_pct: Math.round(rh * 10) / 10,
        on: this.deviceOn });
    } catch {
      if (run === this.active) { this.status = '采样上报失败'; }
    } finally { this.sampling = false; }
  }

  private async subscribe(run: number, after: number): Promise<void> {
    const query = ['metadata', 'command', 'telemetry', 'event']
      .map((topic: string) => 'topic=' + encodeURIComponent(BASE + topic)).join('&');
    let cursor = after;
    while (run === this.active) {
      try {
        const batch = JSON.parse(await request('/subscribe?' + query + '&after=' + cursor)) as Message[];
        for (const m of batch) {
          if (run !== this.active) { return; }
          const p = m.payload;
          if (m.topic === BASE + 'command' && p.on !== undefined) {
            this.deviceOn = p.on;
            await publish('event', { device_id: DEVICE, ts: now(), on: this.deviceOn,
              event: 'switch_applied', request_id: p.request_id });
          } else if (m.topic === BASE + 'telemetry' && p.on !== undefined) {
            this.samples = this.samples.slice(-23).concat([p]);
            this.observedOn = p.on;
            this.ready = true;
          } else if (m.topic === BASE + 'metadata') {
            this.locationName = p.location ?? DEVICE;
          } else if (m.topic === BASE + 'event' && p.on !== undefined) {
            this.observedOn = p.on;
            this.ackId = p.request_id ?? '';
            this.receipt = p.ts + '　' + this.ackId + '　' + (p.on ? '已打开' : '已关闭');
            if (this.ackId === this.expectedId) { this.pending = false; }
          }
          hilog.debug(0x0001, 'DewDial', 'RX #%{public}d %{public}s', m.id, m.topic.slice(BASE.length));
          cursor = m.id;
        }
        if (run === this.active) { this.status = '正在订阅'; }
      } catch {
        if (run !== this.active) { return; }
        this.status = '订阅中断，正在重连';
        await new Promise<void>((resolve: () => void) => { setTimeout(resolve, 1000); });
      }
    }
  }

  private async control(value: boolean): Promise<void> {
    this.pending = true;
    const target: Target = { on: value };
    try {
      const m = JSON.parse(await request('/control', JSON.stringify(target))) as Message;
      this.expectedId = m.payload.request_id ?? '';
      if (this.expectedId === this.ackId) { this.pending = false; }
    } catch { this.pending = false; this.status = '下发失败，请重试'; }
  }

  private value(temperature: boolean): string {
    if (!this.samples.length) { return '—'; }
    const s = this.samples[this.samples.length - 1];
    const v = temperature ? s.temperature_c : s.humidity_pct;
    return v === undefined ? '—' : v.toFixed(1);
  }
  private points(temperature: boolean): number[][] {
    const min = temperature ? 22 : 46;
    const max = temperature ? 26 : 56;
    return this.samples.map((s: Payload, i: number): number[] => {
      const v = temperature ? s.temperature_c : s.humidity_pct;
      const width = this.smallScreen ? 135 : 256;
      const height = this.smallScreen ? 13 : 60;
      return [4 + i * width / Math.max(1, this.samples.length - 1), height + 3 - ((v ?? min) - min) * height / (max - min)];
    });
  }

  @Builder
  graph(temperature: boolean) {
    Column({ space: 3 }) {
      Text(temperature ? '温度（22～26 °C）' : '相对湿度（46～56 %RH）').fontSize(14)
      if (this.samples.length > 1) {
        Polyline().width(266).height(70).points(this.points(temperature)).fillOpacity(0)
          .stroke(temperature ? '#0C7068' : '#9D502E').strokeWidth(2)
      } else {
        Text('等待连续采样').height(70).fontSize(13)
      }
    }.alignItems(HorizontalAlign.Start)
  }

  @Builder
  watch() {
    Column({ space: 3 }) {
      if (this.controlPage) {
        Text('模拟设备开关').fontSize(15).fontColor('#173238').fontWeight(FontWeight.Bold)
        Text(this.ready ? (this.observedOn ? '设备已打开' : '设备已关闭') : '等待订阅')
          .fontSize(16).fontColor('#007D68')
        Row({ space: 4 }) {
          Button('打开').fontSize(12).height(25).width(54).padding({ left: 2, right: 2 })
            .enabled(this.ready && !this.pending && !this.observedOn).onClick(() => { this.control(true); })
          Button('关闭').fontSize(12).height(25).width(54).padding({ left: 2, right: 2 })
            .enabled(this.ready && !this.pending && this.observedOn).onClick(() => { this.control(false); })
        }
        Text(this.pending ? '等待回执' : this.receipt.startsWith('尚') ? this.receipt :
          '已确认 ' + this.ackId).fontSize(11).fontColor('#173238')
        Text(this.samples.length ? '最新采样 #' + this.samples[this.samples.length - 1].seq : this.status).fontSize(11).fontColor('#173238')
        Button('返回趋势').fontSize(12).height(24).onClick(() => { this.controlPage = false; })
      } else {
        Text('DewDial · 环境监测').fontSize(13).fontColor('#173238').fontWeight(FontWeight.Bold)
        Text('温度  ' + this.value(true) + ' °C').fontSize(14).fontColor('#173238')
        Polyline().width(144).height(18).points(this.points(true)).fillOpacity(0).stroke('#007D68').strokeWidth(2)
        Text('相对湿度  ' + this.value(false) + ' %RH').fontSize(14).fontColor('#173238')
        Polyline().width(144).height(18).points(this.points(false)).fillOpacity(0).stroke('#AB532F').strokeWidth(2)
        Text(this.samples.length ? '2 s / 次　样本 #' + this.samples[this.samples.length - 1].seq : this.status)
          .fontSize(11).fontColor('#173238').maxLines(1)
        if (this.ready) {
          Button('开关控制').fontSize(12).height(23).onClick(() => { this.controlPage = true; })
        } else {
          Button('重新连接').fontSize(12).height(23).onClick(() => { this.start(++this.active); })
        }
      }
    }.justifyContent(FlexAlign.Center).width('100%').height('100%').backgroundColor('#FAFCFC')
  }

  build() {
    if (this.smallScreen) {
      this.watch()
    } else {
    Scroll() {
      Column({ space: 12 }) {
        Text('DewDial').fontSize(27).fontWeight(FontWeight.Bold)
        Text(this.locationName + '　/　' + DEVICE).fontSize(14)
        Text(this.status).fontSize(14).fontColor('#23635D')
        Text(this.value(true) + ' °C    ' + this.value(false) + ' %RH').fontSize(27)
        Text(this.samples.length ? '最新样本 #' + this.samples[this.samples.length - 1].seq : '等待采样')
        this.graph(true)
        this.graph(false)
        Text('横轴为采样序号 · 每 2 秒采样 · 最近 24 条').fontSize(12)
        Text(this.ready ? (this.observedOn ? '设备已打开' : '设备已关闭') : '等待设备状态').fontWeight(FontWeight.Bold)
        Row({ space: 12 }) {
          Button('打开').enabled(this.ready && !this.pending && !this.observedOn)
            .onClick(() => { this.control(true); })
          Button('关闭').enabled(this.ready && !this.pending && this.observedOn)
            .onClick(() => { this.control(false); })
        }
        Text(this.pending ? '正在等待设备回执' : this.receipt).fontSize(13)
        if (!this.ready) {
          Button('重新连接').onClick(() => { this.start(++this.active); })
        }
      }.alignItems(HorizontalAlign.Start).padding(22).width('100%')
    }.height('100%').width('100%')
    }
  }
}
