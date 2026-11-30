// 跨岗位统一校验：页面预览、PDF / JSON 下载、投递准备与助手确认都用同一判定。
import type { ResumeVersion } from './types'

export function versionBelongsToJob(version: ResumeVersion | null | undefined, jobId: string | null | undefined): boolean {
  return !!version && !!jobId && version.jobId === jobId
}

export function versionsForJob<T extends ResumeVersion>(versions: T[], jobId: string): T[] {
  if (!jobId) return []
  return versions.filter(v => versionBelongsToJob(v, jobId))
}
