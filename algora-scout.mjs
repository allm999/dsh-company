import { fetchFor } from './net.mjs'

const proxy = process.env.COMPANY_ALGORA_PROXY || ''
const category = /\b(docs?|documentation|translation|locali[sz]ation|examples?|tests?|coverage|readme|formatting|accessibility)\b/i
const sensitive = /\b(vulnerabilit\w*|exploit\w*|bypass\w*|injection|pentest\w*|cve|security|credentials?|authentication)\b/i

async function github(path) {
  const response = await fetchFor(proxy, 'https://api.github.com' + path, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Company-Algora-Scout' },
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  })
  if (!response.ok) throw new Error('GitHub HTTP ' + response.status)
  return response.json()
}

async function scout() {
  const queries = ['is:issue is:open no:assignee "algora.io" in:body', 'is:issue is:open no:assignee "algora.io" in:comments']
  const searches = await Promise.all(queries.map(query => github('/search/issues?sort=updated&per_page=50&q=' + encodeURIComponent(query))))
  const issues = [...new Map(searches.flatMap(result => result.items).map(issue => [issue.id, issue])).values()]
    .filter(issue => category.test(issue.title) && !sensitive.test([issue.title, issue.body, ...issue.labels.map(label => label.name)].join(' ')))
    .slice(0, 6)
  const candidates = []
  let unavailable = 0
  for (const issue of issues) {
    const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)$/.exec(issue.html_url)
    if (!match || issue.comments > 30) continue
    let comments
    try {
      comments = await github('/repos/' + match[1] + '/issues/' + match[2] + '/comments?per_page=30')
    } catch {
      unavailable++
      continue
    }
    if (comments.some(comment => /(?:^|\s)\/claim\b|github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/i.test(comment.body))) continue
    const announcement = comments.toReversed().find(comment => comment.user?.login === 'algora-io[bot]'
      && /https:\/\/(?:console\.)?algora\.io\//i.test(comment.body)
      && /(?:\$\s*[\d,.]+|USD\s*[\d,.]+)/i.test(comment.body))
    if (!announcement || /\b(?:paid|cancelled|canceled|awarded)\b/i.test(announcement.body.split('\n')[0])) continue
    candidates.push({
      title: issue.title,
      issue: issue.html_url,
      officialComment: announcement.html_url,
      listedAmount: announcement.body.match(/(?:\$\s*[\d,.]+|USD\s*[\d,.]+)/i)[0],
      needsReview: ['赏金是否仍有效', '关联 PR 与实际认领', '项目的 AI 使用规则', '账户收款资格'],
    })
  }
  return { checkedAt: new Date().toISOString(), matchedTitles: issues.length, unavailable, candidates }
}

try {
  console.log(JSON.stringify(await scout(), null, 2))
} catch (error) {
  console.error('赏金筛选失败：' + error.message)
  process.exitCode = 1
}
