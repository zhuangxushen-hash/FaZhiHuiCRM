import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { OcrService } from '../utils/ocr.util';

const execFileAsync = promisify(execFile);

// 列出微信所有窗口的编号与面积，视频号内容只能截屏后识别
const WINDOW_SCRIPT = `import Foundation
import CoreGraphics
let opts = CGWindowListOption(arrayLiteral: .optionOnScreenOnly, .excludeDesktopElements)
if let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] {
    for w in list {
        let owner = w[kCGWindowOwnerName as String] as? String ?? ""
        if owner.contains("WeChat") || owner.contains("微信") {
            let num = w[kCGWindowNumber as String] as? Int ?? 0
            let bounds = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
            let width = bounds["Width"] as? Double ?? 0
            let height = bounds["Height"] as? Double ?? 0
            if num > 0 && width > 400 && height > 300 {
                print("\\(num) \\(Int(width * height))")
            }
        }
    }
}
`;

// 截屏识别结果
export interface ChannelsCaptureResult {
  // 截图的临时文件路径，确认入库时复制到证据目录
  shotPath: string;
  // 截图内容，data URL 形式供前端预览
  shotDataUrl: string;
  // OCR 识别出的文字
  text: string;
}

/**
 * 视频号屏幕截取
 * 视频号没有网页版与搜索接口，自动采集不可行；
 * 这里截取微信窗口后调用系统 OCR 识别文字，由经办人校对后入库并生成举报书。
 */
@Injectable()
export class ChannelsCaptureService {
  private readonly logger = new Logger(ChannelsCaptureService.name);
  private swiftScriptPath = '';

  constructor(private readonly ocrService: OcrService) {}

  // 截取当前屏幕上的微信窗口并识别文字
  async capture(): Promise<ChannelsCaptureResult> {
    if (process.platform !== 'darwin') {
      throw new BadRequestException('屏幕截取仅支持 macOS 本机运行');
    }
    const windowId = await this.resolveWechatWindow();
    if (!windowId) {
      throw new BadRequestException('没有找到微信窗口，请先打开微信并停留在视频号内容页');
    }
    const shotPath = join(
      tmpdir(),
      `channels_capture_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.png`,
    );
    try {
      // -l 只截指定窗口，-x 关闭截图音效，-o 去掉窗口阴影
      await execFileAsync('screencapture', ['-x', '-o', '-l', String(windowId), shotPath], {
        timeout: 20000,
      });
    } catch (error) {
      this.logger.warn(`微信窗口截屏失败：${(error as Error).message}`);
      throw new BadRequestException('截屏失败，请在系统设置中允许本程序录制屏幕');
    }
    const buffer = await fs.readFile(shotPath).catch(() => null);
    if (!buffer || buffer.length === 0) {
      throw new BadRequestException('截屏结果为空，请确认微信窗口未被最小化');
    }
    const text = await this.ocrService.recognizeFile(shotPath);
    return {
      shotPath,
      shotDataUrl: `data:image/png;base64,${buffer.toString('base64')}`,
      text,
    };
  }

  // 取面积最大的微信窗口，主窗口通常就是正在浏览视频号的窗口
  private async resolveWechatWindow(): Promise<number> {
    try {
      const script = await this.ensureSwiftScript();
      const { stdout } = await execFileAsync('swift', [script], {
        timeout: 30000,
        maxBuffer: 1024 * 1024,
      });
      const windows = stdout
        .split('\n')
        .map((line) => line.trim().split(' '))
        .filter((parts) => parts.length === 2 && Number(parts[0]) > 0)
        .map((parts) => ({ id: Number(parts[0]), area: Number(parts[1]) }))
        .sort((a, b) => b.area - a.area);
      return windows[0]?.id || 0;
    } catch (error) {
      this.logger.warn(`读取微信窗口失败：${(error as Error).message}`);
      return 0;
    }
  }

  // 首次使用时把窗口脚本落到临时目录
  private async ensureSwiftScript(): Promise<string> {
    if (this.swiftScriptPath) {
      return this.swiftScriptPath;
    }
    const target = join(tmpdir(), 'sentiment_wechat_window.swift');
    await fs.writeFile(target, WINDOW_SCRIPT, 'utf8');
    this.swiftScriptPath = target;
    return target;
  }
}
