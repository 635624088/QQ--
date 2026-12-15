import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
import { cancelLoginTask, createLoginTask, currentLoginQQ, getMiniappCode, QQ_MINIAPP_APP_ID, queryLoginStatus, switchLoginQQ } from '../../services/qq-login/service';
export {};

const { createAuthRequired } = require('./middleware');

function publicTask(task: any) {
    return {
        task_id: task.taskId,
        status: task.status,
        qr_image: task.qrImage,
        expires_at: task.expiresAt,
    };
}

function sendError(res: Response, error: any, fallback: string): void {
    res.json({
        ok: false,
        error: String(error?.message || '').trim() || fallback,
    });
}

function mountQqLoginRoutes(app: Application, ctx: AdminContext): void {
    app.use('/api/qq-login', createAuthRequired(ctx));

    app.post('/api/qq-login/tasks', async (_req: Request, res: Response) => {
        try {
            let task = await createLoginTask();
            // 「QQ扫码登录」就是要给用户一张新码。
            // 如果 NapCat 里还留着上一个 QQ 的登录态，后端会返回
            // status='confirmed' 且没有二维码 —— 用户点了却没码可扫。
            // 这时主动注销旧登录态，换一张新码回来。
            if (task.status === 'confirmed' && !task.qrImage) {
                try {
                    task = await switchLoginQQ();
                }
                catch (error: any) {
                    console.log(`[qq-login] 换取新二维码失败: ${error?.message || error}`);
                }
            }
            res.json({ ok: true, data: publicTask(task) });
        }
        catch (error: any) {
            sendError(res, error, 'QQ 登录任务创建失败');
        }
    });

    app.post('/api/qq-login/tasks/:taskId/status', async (req: Request, res: Response) => {
        try {
            const task = await queryLoginStatus(String(req.params.taskId || ''));
            res.json({ ok: true, data: publicTask(task) });
        }
        catch (error: any) {
            sendError(res, error, 'QQ 登录状态查询失败');
        }
    });

    app.post('/api/qq-login/tasks/:taskId/code', async (req: Request, res: Response) => {
        try {
            const result = await getMiniappCode(String(req.params.taskId || ''));
            res.json({ ok: true, data: { code: result.code, nickname: result.nickname || '', app_id: QQ_MINIAPP_APP_ID } });
        }
        catch (error: any) {
            sendError(res, error, 'QQ 小程序授权 Code 获取失败');
        }
    });

    app.post('/api/qq-login/tasks/:taskId/cancel', async (req: Request, res: Response) => {
        try {
            await cancelLoginTask(String(req.params.taskId || ''));
            res.json({ ok: true });
        }
        catch (error: any) {
            sendError(res, error, 'QQ 登录任务取消失败');
        }
    });

    /**
     * 切换 QQ：注销 NapCat 里当前登录的 QQ，返回一张新二维码。
     *
     * NapCat 同一时刻只能登录一个 QQ，而免扫码换码会把 QQ 留在登录态，
     * 用户想换另一个 QQ 时必须走这条路。
     */
    app.post('/api/qq-login/current', async (_req: Request, res: Response) => {
        try {
            const info = await currentLoginQQ();
            res.json({ ok: true, data: info });
        }
        catch (error: any) {
            sendError(res, error, '查询当前 QQ 失败');
        }
    });

    app.post('/api/qq-login/switch', async (_req: Request, res: Response) => {
        try {
            const task = await switchLoginQQ();
            res.json({ ok: true, data: publicTask(task) });
        }
        catch (error: any) {
            sendError(res, error, '切换 QQ 失败');
        }
    });
}

module.exports = { mountQqLoginRoutes };
