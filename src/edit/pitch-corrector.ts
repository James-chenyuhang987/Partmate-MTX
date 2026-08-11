/**
 * 音高校正器（控制层）：点谱面音符 → 选中高亮 → ±半音/八度 → 改底层
 * MusicXML → OSMD 重渲染 → 重新选中。纯逻辑在 xml-pitch.ts。
 *
 * 命中测试走 OSMD 图形层（GraphicSheet 的图形音符 boundingBox），
 * XML 定位键 = (声部序号, 小节号, 小节内 beat, midi)——两边同源同单位。
 */
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import {
  diatonicShift, elSpelledName, findNoteEl, keyFifthsAt, moveNoteToPart, parseScoreXml,
  serializeScoreXml, shiftPitch, switchNoteVoice,
} from './xml-pitch';
import { midiToNoteName } from '../vendor/sing-attune/note-name';

type AnyObj = Record<string, any>;

interface Selection {
  partIndex: number;
  measureNumber: number;
  beatInMeasure: number;
  midi: number;
  /** voice 号：双 voice 谱上"同拍同音高"必须靠它区分，否则会改到另一条线的音 */
  voice: string;
}

interface HitNote extends Selection {
  x: number;
  y: number;
  w: number;
  h: number;
}

const SEL_CLASS = 'pitch-sel';
/** 命中半径（版刻单位）：音符头很小，允许点偏一点 */
const HIT_RADIUS = 2.5;

function walkGraphicalNotes(osmd: OpenSheetMusicDisplay): HitNote[] {
  const anyOsmd = osmd as unknown as AnyObj;
  const instruments: AnyObj[] = anyOsmd.Sheet?.Instruments ?? [];
  const indexOf = new Map<AnyObj, number>(instruments.map((ins, i) => [ins, i]));
  const out: HitNote[] = [];
  for (const row of anyOsmd.GraphicSheet?.MeasureList ?? []) {
    for (const gm of row ?? []) {
      const partIndex = indexOf.get(gm?.ParentStaff?.ParentInstrument);
      const measureNumber = gm?.parentSourceMeasure?.MeasureNumber;
      if (partIndex === undefined || measureNumber === undefined) continue;
      for (const se of gm?.staffEntries ?? []) {
        for (const gve of se?.graphicalVoiceEntries ?? []) {
          for (const gn of gve?.notes ?? []) {
            const src = gn?.sourceNote;
            const box = gn?.boundingBox;
            const x = box?.absolutePosition?.x;
            const y = box?.absolutePosition?.y;
            // 必须排除休止符：OSMD 给带 display-step/display-octave 的休止
            // 也合成了 Pitch，不排会把休止选成音符（音名荒诞如 B7），
            // 之后所有编辑都定位失败——用户点音符附近很容易撞上它
            if (!src?.Pitch || src.isRest?.() || typeof x !== 'number' || typeof y !== 'number') continue;
            out.push({
              partIndex,
              measureNumber,
              beatInMeasure: (src.ParentVoiceEntry?.Timestamp?.RealValue ?? 0) * 4,
              midi: src.halfTone + 12,
              voice: String(src.ParentVoiceEntry?.ParentVoice?.VoiceId ?? ''),
              x,
              y,
              w: box?.size?.width ?? 1.2,
              h: box?.size?.height ?? 1.2,
            });
          }
        }
      }
    }
  }
  return out;
}

export class PitchCorrector {
  private doc: Document;
  private selected: Selection | null = null;
  /** 显示用音名，直接读自 XML 实际拼写 */
  private selectedName = '';

  constructor(
    private readonly osmd: OpenSheetMusicDisplay,
    xmlText: string,
    /** 每次修改后调用：拿新 XML 重渲染谱面（渲染完本类会自行重画选中框） */
    private readonly rerender: (xml: string) => Promise<void>,
    private readonly onSelectionChange: (label: string) => void,
  ) {
    this.doc = parseScoreXml(xmlText);
  }

  /** 点击（版刻单位坐标）。命中音符返回 true。 */
  handleClick(unitX: number, unitY: number): boolean {
    let best: { note: HitNote; dist: number } | null = null;
    for (const note of walkGraphicalNotes(this.osmd)) {
      const cx = note.x + note.w / 2;
      const cy = note.y + note.h / 2;
      const dist = Math.hypot(unitX - cx, unitY - cy);
      if (dist <= HIT_RADIUS && (best === null || dist < best.dist)) best = { note, dist };
    }
    if (!best) return false;
    this.selected = { ...best.note };
    const el = findNoteEl(this.doc, best.note.partIndex, best.note.measureNumber, best.note.beatInMeasure, best.note.midi, best.note.voice);
    this.selectedName = (el && elSpelledName(el)) ?? midiToNoteName(best.note.midi);
    this.drawSelection();
    this.onSelectionChange(this.label());
    return true;
  }

  /** ±半音/±12 八度。升降号拼写跟当前调号。 */
  async shift(semitones: number): Promise<void> {
    await this.applyEdit((el) => {
      const sel = this.selected as Selection;
      return shiftPitch(el, semitones, keyFifthsAt(this.doc, sel.partIndex, sel.measureNumber));
    });
  }

  /** ±一个音级（线/间），变化音按当前调号——OMR 认错线时的标准修法。 */
  async shiftStep(direction: 1 | -1): Promise<void> {
    await this.applyEdit((el) => {
      const sel = this.selected as Selection;
      return diatonicShift(el, direction, keyFifthsAt(this.doc, sel.partIndex, sel.measureNumber));
    });
  }

  /**
   * 把选中音符搬到相邻谱表（+1 下一行 / -1 上一行）——治 OMR 把音归错行
   * （上下两行串）。搬走处留等长休止，保住原谱表的时间轴。
   */
  async moveToPart(direction: 1 | -1): Promise<void> {
    if (!this.selected) return;
    const partCount = ((this.osmd as unknown as AnyObj).Sheet?.Instruments ?? []).length;
    const target = this.selected.partIndex + direction;
    if (target < 0 || target >= partCount) {
      this.onSelectionChange(`已是${direction === 1 ? '最下' : '最上'}一行谱表`);
      return;
    }
    const result = moveNoteToPart(this.doc, this.selected, target);
    if (!result.ok) {
      this.onSelectionChange(`搬不过去：${result.reason}`);
      return;
    }
    const { voice } = result;
    this.selected = { ...this.selected, partIndex: target, voice };
    await this.rerender(serializeScoreXml(this.doc));
    this.drawSelection();
    this.onSelectionChange(`${this.label()}（已搬到第 ${target + 1} 行谱表 · 第 ${voice} 线）`);
  }

  /** 本谱表内换到另一条分支线（divisi 的上/下线互换）。 */
  async switchVoice(): Promise<void> {
    if (!this.selected) return;
    const next = switchNoteVoice(this.doc, this.selected);
    if (next === null) {
      this.onSelectionChange('定位失败：换个音符试试');
      return;
    }
    this.selected = { ...this.selected, voice: next };
    await this.rerender(serializeScoreXml(this.doc));
    this.drawSelection();
    this.onSelectionChange(`${this.label()}（已换到第 ${next} 线）`);
  }

  private async applyEdit(edit: (el: Element) => number | null): Promise<void> {
    if (!this.selected) return;
    const { partIndex, measureNumber, beatInMeasure, midi, voice } = this.selected;
    const el = findNoteEl(this.doc, partIndex, measureNumber, beatInMeasure, midi, voice);
    if (!el) {
      this.onSelectionChange('定位失败：换个音符试试');
      return;
    }
    const next = edit(el);
    if (next === null) return;
    this.selected.midi = next;
    this.selectedName = elSpelledName(el) ?? midiToNoteName(next);
    await this.rerender(serializeScoreXml(this.doc));
    this.drawSelection();
    this.onSelectionChange(this.label());
  }

  exportXml(): string {
    return serializeScoreXml(this.doc);
  }

  clearSelectionOverlay(): void {
    const svg = (this.osmd as unknown as AnyObj).container?.querySelector?.('svg');
    svg?.querySelectorAll(`.${SEL_CLASS}`).forEach((el: Element) => el.remove());
  }

  private label(): string {
    if (!this.selected) return '';
    return `已选中：第 ${this.selected.measureNumber} 小节 ${this.selectedName}`;
  }

  private drawSelection(): void {
    this.clearSelectionOverlay();
    if (!this.selected) return;
    const anyOsmd = this.osmd as unknown as AnyObj;
    const svg: SVGSVGElement | null = anyOsmd.container?.querySelector?.('svg') ?? null;
    if (!svg) return;
    const { partIndex, measureNumber, beatInMeasure, midi, voice } = this.selected;
    // 重渲染后 bbox 会变，按逻辑键重新找图形音符（voice 同样要对上）
    const all = walkGraphicalNotes(this.osmd).filter(
      (n) => n.partIndex === partIndex && n.measureNumber === measureNumber
        && Math.abs(n.beatInMeasure - beatInMeasure) < 0.01 && n.midi === midi,
    );
    const hit = all.find((n) => n.voice === voice) ?? all[0];
    if (!hit) return;
    const scale = 10 * (anyOsmd.Zoom || 1);
    const pad = 0.6;
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('class', SEL_CLASS);
    rect.setAttribute('x', String((hit.x - pad) * scale));
    rect.setAttribute('y', String((hit.y - pad) * scale));
    rect.setAttribute('width', String((hit.w + 2 * pad) * scale));
    rect.setAttribute('height', String((hit.h + 2 * pad) * scale));
    rect.setAttribute('fill', 'rgba(122,77,190,0.25)');
    rect.setAttribute('stroke', '#7a4dbe');
    rect.setAttribute('stroke-width', '1.5');
    rect.setAttribute('rx', '3');
    rect.setAttribute('pointer-events', 'none');
    svg.append(rect);
  }
}
