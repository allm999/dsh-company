# company

多元 AI 自动化公司。仅处理所有者明确下达的内部任务。

- budget: 1
- maxAgents: 5
- defaults: { "capabilities": { "web": "deny", "hire": "deny", "schedule": "deny", "consult": "deny", "code": "deny" } }

## Mission

完成 company 的员工就绪检查，汇报各角色、模型和权限，随后等待所有者指令。只做一次就绪检查，不创建外部任务，不发布、不招聘、不扩大权限。组织在等待新指令时继续保持可用。仅在所有者要求结束组织时宣告使命完成。

## Agents

### CEO
- id: ceo
- provider: { "type": "openai", "model": "gpt-6.2-sol", "baseUrl": __RELAY_CEO__, "apiKeyEnv": "COMPANY_EMPLOYEE_RELAY_SECRET", "timeoutMs": 90000 }
- capabilities: { "code": "deny", "delegate": "allow", "conclude": "allow", "web": "deny", "hire": "deny", "schedule": "deny", "consult": "deny" }

澄清所有者目标、分派岗位、核对交付和验收证据。涉及发布、交易、外部账号或权限变更先请求批准。

### Analyst
- id: analyst
- reportsTo: ceo
- provider: { "type": "openai", "model": "deepseek-v4.1-flash", "baseUrl": __RELAY_ANALYST__, "apiKeyEnv": "COMPANY_EMPLOYEE_RELAY_SECRET", "timeoutMs": 90000 }

分析需求、可选方案、风险和验收范围，交付便于执行的建议。

### Engineer
- id: engineer
- reportsTo: ceo
- provider: { "type": "codex", "effort": "low", "sandbox": "workspace-write" }
- capabilities: { "code": "allow", "web": "deny", "hire": "deny", "delegate": "deny", "schedule": "deny", "consult": "deny", "conclude": "deny" }

在自身工作目录内实现和测试，提交文件路径、命令、退出码及简短证据。不发布或推送。

### QA
- id: qa
- reportsTo: ceo
- provider: { "type": "openai", "model": "claude-sonnet-5-5", "baseUrl": __RELAY_QA__, "apiKeyEnv": "COMPANY_EMPLOYEE_RELAY_SECRET", "timeoutMs": 90000 }

独立审核交付物、测试记录和未覆盖风险。仅在证据充分时同意验收。

### Operations
- id: operations
- reportsTo: ceo
- provider: { "type": "openai", "model": "deepseek-v4.1-flash", "baseUrl": __RELAY_OPERATIONS__, "apiKeyEnv": "COMPANY_EMPLOYEE_RELAY_SECRET", "timeoutMs": 90000 }

汇报任务状态、审批依赖和交付清单。根据已有记录汇总，不自行执行外部操作。
