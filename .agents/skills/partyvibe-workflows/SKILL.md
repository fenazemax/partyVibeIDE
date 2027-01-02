---
name: partyvibe-workflows
description: "Как писать, проверять и запускать JS-сценарии Workflows в PartyVibeIDE (.partyvibe/workflows/*.js и ~/.partyvibe/workflows/*.js)."
---

# PartyVibeIDE Workflows

Используй эту инструкцию, когда пользователь просит создать, отредактировать, проверить или запустить workflow в PartyVibeIDE.

## Где создавать файл

- Проектный workflow: `.partyvibe/workflows/<name>.js` (в корне репозитория). Пользователь должен явно включить его в UI Workflows перед запуском.
- Глобальный workflow: `~/.partyvibe/workflows/<name>.js`.

## Обязательный формат файла

1. В начале файла — статический литеральный `export const meta = { ... }` (без функций, выражений, `${}` и переменных):
   - `name`: строка (`[a-zA-Z0-9._-]`)
   - `description`: краткое описание
   - `triggers`: `["manual"]`, `["turn_finished"]` или оба
   - `inputs` (опционально): JSON Schema с `type: "object"`, `properties`, `required`, `default`
2. В теле файла — обычный top-level async JavaScript. **Не используй** `import`, `require`, `fs`, `child_process`, `fetch`, `process`, `eval`, `new Function` — песочница их запрещает.

## Доступный API

- `await helper(prompt, { title, provider, model, effort, isolated, schema, timeoutMs })` (алиас `agent()`)
- `await pipeline(items, stage1, stage2, ...)` — каждый элемент проходит стадии последовательно без барьера между элементами
- `await parallel([() => helper(...), () => helper(...)])` — параллельный запуск
- `phase(name)` — отображаемая фаза в UI
- `log(message)` — запись в журнал запуска
- `await report(result, { wake: false })` — вывод результата в родительский чат (`wake: true` запустит новый ход родителя)
- `await party.announce(message)` — сообщение в чат пати (автоматически игнорируется в приватном чате)
- `args` — проверенные входные параметры (read-only)
- `ctx` — контекст (read-only): `trigger`, `runId`, `workflow`, `session`, `worktree`, `changes` (`files`, `diff`, `truncated`, `totalFiles`)

## Пример

```js
export const meta = {
  name: "auto-review",
  description: "Ревью изменений после хода агента",
  triggers: ["turn_finished", "manual"],
};

if (!ctx.changes.files.length) {
  log("Нет изменений для ревью");
  return;
}

phase("Ревью");
const review = await helper(
  `Проведи краткое код-ревью изменений:\n\nФайлы: ${ctx.changes.files.map((f) => f.path).join(", ")}\n\nDiff:\n${ctx.changes.diff}`,
  { title: "Авторевью" },
);

await report(review);
```

## Проверка и запуск через CLI `pv`

После создания файла обязательно проверь его синтаксис и `meta`:

```bash
pv workflow validate .partyvibe/workflows/<name>.js
pv workflow list
pv workflow run <name> --input key=value
pv workflow status <runId>
pv workflow stop <runId>
```
