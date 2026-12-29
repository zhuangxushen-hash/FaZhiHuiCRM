import { Injectable, Logger } from '@nestjs/common';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

// macOS 内置 Vision 识别脚本：本地开发直接用系统能力，无需额外装依赖
// 线上 Ubuntu 没有 Vision，需要配置 OCR_COMMAND 指定外部命令（如 tesseract）
const MAC_OCR_SCRIPT = `import Foundation
import Vision
import AppKit

for path in CommandLine.arguments.dropFirst() {
    guard let image = NSImage(contentsOfFile: path),
          let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        print("\\(path)\\tERROR")
        continue
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    request.usesLanguageCorrection = true
    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    do {
        try handler.perform([request])
        let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
        print("\\(path)\\t\\(lines.joined(separator: " "))")
    } catch {
        print("\\(path)\\tERROR")
    }
}
`;

/**
 * 图片文字识别
 * 1. 优先使用 OCR_COMMAND 环境变量指定的命令，模板中用 {image} 占位图片路径；
 * 2. macOS 上未配置命令时，回落到系统 Vision（内置脚本，识别效果最好）；
 * 3. 都没有时返回空串，不阻断采集主流程。
 */
@Injectable()
export class OcrService {
  private readonly logger = new Logger(OcrService.name);
  private swiftScriptPath = '';
  // 识别结果内存缓存：同一封面图在增量采集与多任务间会反复出现，缓存后不再重复下载与识别
  private readonly cache = new Map<string, { text: string; at: number }>();
  private static readonly CACHE_TTL_MS = 6 * 60 * 60 * 1000;
  private static readonly CACHE_LIMIT = 500;

  // 读缓存：超过有效期按未命中处理
  private readCache(url: string): string | null {
    const hit = this.cache.get(url);
    if (!hit) {
      return null;
    }
    if (Date.now() - hit.at > OcrService.CACHE_TTL_MS) {
      this.cache.delete(url);
      return null;
    }
    return hit.text;
  }

  // 写缓存：只缓存识别出文字的结果，超出上限时按写入顺序淘汰最早的
  private writeCache(url: string, text: string): void {
    if (!text) {
      return;
    }
    if (this.cache.size >= OcrService.CACHE_LIMIT) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) {
        this.cache.delete(oldest.value);
      }
    }
    this.cache.set(url, { text, at: Date.now() });
  }

  // 识别网络图片，下载失败或识别失败都返回空串
  // platform 用于选择正确的 Referer，小红书与抖音的图片 CDN 防盗链不同
  async recognizeUrl(url: string, platform?: string): Promise<string> {
    if (!url) {
      return '';
    }
    const cached = this.readCache(url);
    if (cached !== null) {
      return cached;
    }
    const referer = platform === 'xhs' ? 'https://www.xiaohongshu.com/' : 'https://www.douyin.com/';
    const filePath = join(
      tmpdir(),
      `sentiment_ocr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`,
    );
    try {
      const response = await fetch(url, {
        headers: {
          Referer: referer,
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.1 Safari/537.36',
        },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        return '';
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length === 0) {
        return '';
      }
      await fs.writeFile(filePath, buffer);
      const text = await this.recognizeFile(filePath);
      this.writeCache(url, text);
      return text;
    } catch (error) {
      this.logger.warn(`封面图识别失败：${(error as Error).message}`);
      return '';
    } finally {
      await fs.rm(filePath, { force: true }).catch(() => undefined);
    }
  }

  // 识别本地图片文件
  async recognizeFile(filePath: string): Promise<string> {
    const command = process.env.OCR_COMMAND || '';
    if (command) {
      const rendered = command.replace('{image}', filePath);
      try {
        const { stdout } = await execFileAsync('/bin/sh', ['-c', rendered], {
          timeout: 25000,
          maxBuffer: 4 * 1024 * 1024,
        });
        return this.clean(stdout);
      } catch (error) {
        this.logger.warn(`外部 OCR 命令执行失败：${(error as Error).message}`);
        return '';
      }
    }
    if (process.platform !== 'darwin') {
      return '';
    }
    try {
      const script = await this.ensureSwiftScript();
      const { stdout } = await execFileAsync('swift', [script, filePath], {
        timeout: 25000,
        maxBuffer: 4 * 1024 * 1024,
      });
      const tab = stdout.indexOf('\t');
      return this.clean(tab >= 0 ? stdout.slice(tab + 1) : stdout);
    } catch (error) {
      this.logger.warn(`系统 OCR 执行失败：${(error as Error).message}`);
      return '';
    }
  }

  // 把识别结果压成单行，去掉多余的空白
  private clean(raw: string): string {
    return String(raw || '')
      .replace(/\s+/g, ' ')
      .replace(/ERROR$/g, '')
      .trim();
  }

  // 首次使用时把内置脚本落到临时目录
  private async ensureSwiftScript(): Promise<string> {
    if (this.swiftScriptPath) {
      return this.swiftScriptPath;
    }
    const target = join(tmpdir(), 'sentiment_ocr_image.swift');
    await fs.writeFile(target, MAC_OCR_SCRIPT, 'utf8');
    this.swiftScriptPath = target;
    return target;
  }
}
