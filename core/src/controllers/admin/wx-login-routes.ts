import crypto from 'node:crypto';
import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
import { WxLoginService } from '../../services/wx-login/service';
import type { ScanStatus, WxLoginSession, WxLoginChannel } from '../../services/wx-login/service';
import { pcmgrToMap } from '../../services/wx-login/pcmgr-client';

export { };

const { createAuthRequired } = require('./middleware');

const TARGET_APP_ID = 'wx5306c5978fdb76e4';
// 微信二维码寿命约 120s，任务 TTL 必须更长，否则用户扫的是「任务已过期但图还有效」的旧码，
// confirm 时 code 已被微信判无效 → 403 RC_NO_AUTH_ERR。留 180s 余量给扫码+手机确认。
const TASK_TTL_MS = 300_000;
type Status = ScanStatus | 'ready_for_code' | 'failed';
interface Task { id: string; createdAt: number; status: Status; session: WxLoginSession; qr: Buffer; code?: string; pending?: Promise<void>; }
const tasks = new Map<string, Task>();
const wxLogin = new WxLoginService();

function destroy(task: Task): void { wxLogin.destroy(task.session); task.code = undefined; tasks.delete(task.id); }
function publicTask(task: Task) { return { task_id: task.id, app_id: TARGET_APP_ID, status: task.status, expires_at: Math.floor((task.createdAt + TASK_TTL_MS) / 1000) }; }

/**
 * 记住刚扫码成功的微信登录票据。
 *
 * 微信登录票据（login_buffer）是长期有效的免扫码换码凭据：掉线后自动重连
 * 直接用它换新 Code，不需要用户再扫一次码。如果不落盘，微信账号每次掉线
 * 都会退化成「推送二维码 → 等用户扫码 → 100 秒超时」，用户不在手机前就
 * 直接停摆，看起来就是「微信登录没几分钟就掉线了」。
 *
 * 票据按微信账号标识（openid）索引，不依赖账号 id：用户可能在扫码之后才
 * 点「添加账号」填写备注，那时账号 id 还不存在。
 */
const loginBufferByOpenid = new Map<string, string>();
const LOGIN_BUFFER_KEEP = 50;

function rememberLoginBuffer(openid: string, loginBuffer: string): void {
    if (!openid || !loginBuffer) return;
    loginBufferByOpenid.set(openid, loginBuffer);
    while (loginBufferByOpenid.size > LOGIN_BUFFER_KEEP) {
        const oldest = loginBufferByOpenid.keys().next().value;
        if (!oldest) break;
        loginBufferByOpenid.delete(oldest);
    }
}

/** 取回之前扫码时记下的票据，供免扫码换码使用。 */
function getRememberedLoginBuffer(openid: string): string {
    return String(loginBufferByOpenid.get(String(openid || '')) || '').trim();
}
function findTask(req: Request, res: Response): Task | null {
    const task = tasks.get(String(req.params.taskId || ''));
    if (!task || Date.now() - task.createdAt > TASK_TTL_MS) { if (task) destroy(task); res.status(404).json({ ok: false, error: 'Login task not found or expired' }); return null; }
    return task;
}
async function createTask(channel: WxLoginChannel = 'appstore', boundGuid = '', boundQimei = ''): Promise<Task> {
    const { session, qr } = await wxLogin.createQrSession(boundGuid, boundQimei, channel);
    const task: Task = { id: crypto.randomBytes(32).toString('hex'), createdAt: Date.now(), status: 'waiting', session, qr };
    tasks.set(task.id, task);
    return task;
}
async function poll(task: Task): Promise<void> { if (task.status === 'authorized' || task.status === 'ready_for_code') return; task.status = await wxLogin.poll(task.session); }
async function confirm(task: Task): Promise<void> {
    if (task.status !== 'authorized') throw new Error('Waiting for scan authorization');
    await wxLogin.confirm(task.session);
    task.status = 'ready_for_code';
}
async function consumeCode(task: Task): Promise<void> { if (task.status !== 'ready_for_code') throw new Error('Login code is not ready'); task.code = await wxLogin.issueCode(task.session, TARGET_APP_ID); }

function mountWxLoginRoutes(app: Application, ctx: AdminContext): void {
    app.use('/api/wx-login', createAuthRequired(ctx));

    app.post('/api/wx-login/tasks', async (req, res) => {
        if (req.body?.app_id && req.body.app_id !== TARGET_APP_ID) return res.status(400).json({ ok: false, error: 'Unsupported app_id' });
        const channelRaw = String(req.body?.channel || 'appstore').toLowerCase();
        const channel: WxLoginChannel = channelRaw === 'pcmgr' ? 'pcmgr' : 'appstore';
        const boundGuid = String(req.body?.device_guid || req.body?.deviceGuid || '').trim();
        const boundQimei = String(req.body?.device_qimei36 || req.body?.deviceQimei36 || '').trim();
        try {
            const task = await createTask(channel, boundGuid, boundQimei);
            res.json({ ok: true, data: { ...publicTask(task), channel, qr_url: `/api/wx-login/tasks/${task.id}/qr` } });
        } catch (error: any) { res.status(502).json({ ok: false, error: error.message }); }
    });
    app.get('/api/wx-login/tasks/:taskId/qr', (req, res) => { const task = findTask(req, res); if (task) res.type('jpeg').send(task.qr); });
    app.delete('/api/wx-login/tasks/:taskId', (req, res) => {
        const task = tasks.get(String(req.params.taskId || ''));
        if (!task) return res.status(404).json({ ok: false, error: 'Login task not found or expired' });
        destroy(task);
        return res.json({ ok: true });
    });
    app.get('/api/wx-login/tasks/:taskId/status', async (req, res) => { const task = findTask(req, res); if (!task) return; try { if (!task.pending) task.pending = poll(task).finally(() => { task.pending = undefined; }); await task.pending; const data = publicTask(task); if (task.status === 'cancelled' || task.status === 'expired') destroy(task); res.json({ ok: true, data }); } catch (error: any) { task.status = 'failed'; destroy(task); res.status(502).json({ ok: false, error: error.message }); } });
    app.post('/api/wx-login/tasks/:taskId/confirm', async (req, res) => { const task = findTask(req, res); if (!task) return; try { if (!task.pending) task.pending = confirm(task).finally(() => { task.pending = undefined; }); await task.pending; res.json({ ok: true, data: publicTask(task) }); } catch (error: any) { task.status = 'failed'; destroy(task); res.status(502).json({ ok: false, error: error.message }); } });
    app.post('/api/wx-login/tasks/:taskId/code', async (req, res) => { const task = findTask(req, res); if (!task) return; try { if (!task.pending) task.pending = consumeCode(task).finally(() => { task.pending = undefined; }); await task.pending; const openid = String(task.session.openid || ''); const loginBuffer = String(task.session.loginBuffer || ''); const deviceGuid = String(task.session.deviceGuid || ''); const deviceQimei36 = String(task.session.deviceQimei36 || ''); const channel = String(task.session.channel || 'appstore'); if (loginBuffer) rememberLoginBuffer(openid, loginBuffer); const pcmgrCredentials = task.session.pcmgrCredentials ? pcmgrToMap(task.session.pcmgrCredentials) : undefined; const data = { openid: task.session.openid, app_id: TARGET_APP_ID, code: task.code, nickname: task.session.nickname || '', login_buffer: loginBuffer, device_guid: deviceGuid, device_qimei36: deviceQimei36, channel, pcmgr_credentials: pcmgrCredentials, err_msg: 'login:ok' }; destroy(task); res.json({ ok: true, data }); } catch (error: any) { task.status = 'failed'; destroy(task); res.status(502).json({ ok: false, error: error.message }); } });
}
module.exports = { mountWxLoginRoutes, getRememberedWxLoginBuffer: getRememberedLoginBuffer };
