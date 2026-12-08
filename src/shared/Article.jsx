import { WARNING, THRESHOLDS } from './warning.js';

// 纯静态正文：两版页面输出完全相同的 DOM，正文不需要任何 JS 即可阅读
export default function Article({ riskSlot }) {
  return (
    <article className="warning-article" aria-labelledby="warning-title">
      <header className="warning-header">
        <p className="warning-id">{WARNING.id}</p>
        <h1 id="warning-title">{WARNING.title}</h1>
        <dl className="warning-meta">
          <div>
            <dt>发布单位</dt>
            <dd>{WARNING.issuer}</dd>
          </div>
          <div>
            <dt>预警等级</dt>
            <dd className="level-orange">{WARNING.level}</dd>
          </div>
          <div>
            <dt>有效期至</dt>
            <dd>{WARNING.validUntil}</dd>
          </div>
        </dl>
        <p className="warning-summary">{WARNING.summary}</p>
      </header>

      {WARNING.sections.slice(0, 3).map((section) => (
        <section key={section.id} id={section.id} className="warning-section">
          <h2>{section.tag}</h2>
          {section.paragraphs?.map((p, i) => (
            <p key={i}>{p}</p>
          ))}
          {section.list && (
            <ul className="action-list">
              {section.list.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          )}
        </section>
      ))}

      {riskSlot}

      {WARNING.sections.slice(3).map((section) => (
        <section key={section.id} id={section.id} className="warning-section">
          <h2>{section.tag}</h2>
          {section.paragraphs?.map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </section>
      ))}

      <section id="sec-thresholds" className="warning-section">
        <h2>附：暴雨预警等级阈值（可收藏定位 #sec-thresholds）</h2>
        <table className="threshold-table">
          <thead>
            <tr>
              <th>等级</th>
              <th>雨量标准</th>
              <th>级别</th>
            </tr>
          </thead>
          <tbody>
            {THRESHOLDS.map((row) => (
              <tr key={row.label}>
                <td className={`level-${row.label}`}>{row.label}</td>
                <td>{row.rain}</td>
                <td>{row.level}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <footer className="warning-footer">
        <a href="#sec-overview">回到预警概况</a> · 本页段落均可通过 id 锚点收藏
      </footer>
    </article>
  );
}
