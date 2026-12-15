/**
 * 品牌信息（白标）控制。
 *
 * 标志由 core 在运行时注入到 HTML 头部（window.__FARM_BRANDING__），
 * 租户实例下 hideVersion / hideRepo 为 true，用于隐藏版本号与 GitHub 仓库地址。
 *
 * 之所以不用构建期常量：主实例与租户共用同一个镜像，构建期无法区分。
 */
export interface BrandingFlags {
  hideVersion?: boolean
  hideRepo?: boolean
}

declare global {
  interface Window {
    __FARM_BRANDING__?: BrandingFlags
  }
}

function readFlags(): BrandingFlags {
  try {
    const raw = window.__FARM_BRANDING__
    if (raw && typeof raw === 'object')
      return raw
  }
  catch {
    // 忽略：拿不到标志时按「不隐藏」处理，最保守。
  }
  return {}
}

const flags = readFlags()

/** 是否隐藏版本号（Web vX / Core vX） */
export const hideVersion = flags.hideVersion === true

/** 是否隐藏 GitHub 仓库地址 */
export const hideRepo = flags.hideRepo === true
