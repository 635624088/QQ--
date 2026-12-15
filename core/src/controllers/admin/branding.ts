export {};

/**
 * 品牌信息（白标）控制。
 *
 * 背景：多租户分发时，租户看到的界面不应暴露上游项目的版本号与 GitHub 仓库地址。
 * 这些信息原本是「构建期」通过 vite define 烘焙进 web/dist 的，所有实例共用同一个镜像，
 * 因此无法靠前端区分主实例与租户实例。
 *
 * 方案：由 core 在运行时向前端注入一个全局标志 `window.__FARM_BRANDING__`，
 * 前端据此决定是否隐藏版本号 / 开源地址。
 *
 * 开关来源（优先级从高到低）：
 *   1. 环境变量 FARM_BRANDING_MODE = hidden | full（显式指定）
 *   2. 授权模式 FARM_LICENSE_MODE = enabled 时默认 hidden（租户实例自动隐藏）
 *   3. 其余情况 full（主实例保持原样，不受任何影响）
 */

export interface BrandingFlags {
    /** 是否隐藏版本号（Web vX / Core vX） */
    hideVersion: boolean;
    /** 是否隐藏 GitHub 仓库地址 */
    hideRepo: boolean;
}

function envTrim(name: string): string {
    return String(process.env[name] || '').trim().toLowerCase();
}

function resolveMode(): 'hidden' | 'full' {
    const explicit = envTrim('FARM_BRANDING_MODE');
    if (explicit === 'hidden' || explicit === 'full')
        return explicit;
    if (explicit === 'true' || explicit === '1')
        return 'hidden';
    if (explicit === 'false' || explicit === '0')
        return 'full';
    // 未显式指定：授权实例（租户）自动隐藏，主实例保持原样。
    if (envTrim('FARM_LICENSE_MODE') === 'enabled')
        return 'hidden';
    return 'full';
}

function getBrandingFlags(): BrandingFlags {
    const mode = resolveMode();
    return {
        hideVersion: mode === 'hidden',
        hideRepo: mode === 'hidden',
    };
}

/**
 * 生成注入到 HTML 头部的脚本内容。
 * 用 window.__FARM_BRANDING__ 而不是内联表达式，是为了让前端在首屏渲染前就能读到，
 * 避免「先显示版本号再消失」的闪烁。
 */
function getBrandingScript(): string {
    const flags = getBrandingFlags();
    return `<script>window.__FARM_BRANDING__=${JSON.stringify(flags)};</script>`;
}

module.exports = {
    getBrandingFlags,
    getBrandingScript,
};
