// 未知模块兜底：只给出返回入口，不暴露内部接口或集成细节。
export function Placeholder({ moduleKey }: { moduleKey: string; context?: string }) {
  return (
    <div>
      <div className="card">
        <h2>页面不存在</h2>
        <p className="muted">没有找到「{moduleKey}」对应的页面。</p>
        <div className="row">
          <a className="btn sm primary" href="#/resume/master">回到简历中心</a>
          <a className="btn sm" href="#/search">去岗位搜索</a>
        </div>
      </div>
    </div>
  )
}
