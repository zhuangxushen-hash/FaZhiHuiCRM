import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, ValidationPipe } from '@nestjs/common';
import { DataSource } from 'typeorm';
import helmet from 'helmet';
import { existsSync } from 'fs';
import { join, resolve } from 'path';

// 全局异常过滤器：HttpException 按原样透传；其他未捕获异常统一转为 500，
// 并在响应体中保留业务错误信息，避免前端只能显示笼统的“服务器异常”提示
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse();

    if (exception instanceof HttpException) {
      response.status(exception.getStatus()).json(exception.getResponse());
      return;
    }

    const message = exception instanceof Error && exception.message
      ? exception.message
      : '服务器内部错误';
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message,
    });
  }
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.use(helmet());
  app.useGlobalFilters(new AllExceptionsFilter());
  // 开启优雅关闭：进程收到 SIGTERM/SIGINT 时先关闭浏览器上下文，确保采集账号登录态写入磁盘
  app.enableShutdownHooks();
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }));
  // CORS 白名单模式：从环境变量读取允许的来源，开发环境默认允许本地
  const corsOrigins = process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(',').map(s => s.trim())
    : ['http://localhost:5173', 'http://localhost:5174', 'http://localhost:8080', 'http://127.0.0.1:8080'];
  app.enableCors({
    origin: corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  });
  app.setGlobalPrefix('api');

  // 本地免登录部署模式：由后端直接托管前端静态文件（单端口访问，免 nginx / vite）
  if (process.env.LOCAL_NO_AUTH === '1') {
    const frontendDist = process.env.FRONTEND_DIST || resolve(__dirname, '..', '..', 'frontend', 'dist');
    const indexHtml = join(frontendDist, 'index.html');
    if (existsSync(indexHtml)) {
      app.useStaticAssets(frontendDist);
      // SPA 路由回退：非 /api 的 GET 请求统一返回 index.html，交给前端路由接管
      app.use((req: any, res: any, next: any) => {
        if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
        res.sendFile(indexHtml);
      });
      console.log(`[本地模式] 已托管前端静态文件：${frontendDist}`);
    } else {
      console.warn(`[本地模式] 未找到前端构建产物：${indexHtml}`);
    }
  }

  // 非开发环境（生产 / 其他非本地环境）：每次启动自动做一次 schema 同步
  // —— 仅「追加」缺失的表与列，绝不 DROP 已有表/列、不动任何数据（已在本环境验证：仅新增 users.team_id，其余无影响）。
  // 取代原先的手写 ALTER 列表：手写清单易遗漏实体新增列（本次 users.team_id 缺失即导致启动崩溃），
  // 改为由 TypeORM 依据实体元数据自动补齐，从根上消除「本地能跑、服务器不行」的库结构漂移问题。
  if (process.env.NODE_ENV !== 'development') {
    try {
      const dataSource = app.get(DataSource);
      await dataSource.synchronize();
      console.log('[非开发环境] 启动 schema 同步完成：已自动补齐缺失的表/列');
    } catch (e) {
      // schema 同步失败不应阻断启动；原有表仍在，业务多可正常运行
      console.error('[非开发环境] 启动 schema 同步失败（应用仍尝试继续启动）：', e);
    }
  }

  await app.listen(process.env.PORT || 3000);
}
bootstrap();

