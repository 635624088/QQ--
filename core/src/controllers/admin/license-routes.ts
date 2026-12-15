import type { Application, Request, Response } from 'express';
export {};

const license = require('../../services/license');
const { createModuleLogger } = require('../../services/logger');

const licenseLogger = createModuleLogger('license');

/**
 * 授权相关路由。
 * - GET  /api/license/status   查看当前授权状态（面板顶部横幅用）
 * - POST /api/license/redeem   兑换授权码
 */
function mountLicenseRoutes(app: Application): void {
    app.get('/api/license/status', (_req: Request, res: Response) => {
        const status = license.getStatus();
        res.json({ ok: true, data: status });
    });

    app.post('/api/license/redeem', (req: Request, res: Response) => {
        const code = String((req.body || {}).code || '').trim();
        if (!code) {
            return res.status(400).json({ ok: false, error: '请输入兑换码' });
        }
        try {
            const status = license.redeem(code);
            licenseLogger.info('授权兑换成功', { expiresAt: status.expiresAt, subject: status.subject });
            return res.json({ ok: true, data: status });
        } catch (error: any) {
            const message = error?.message ? error.message : String(error || '兑换失败');
            licenseLogger.warn('授权兑换失败', { error: message });
            return res.status(400).json({ ok: false, error: message });
        }
    });
}

module.exports = { mountLicenseRoutes };
