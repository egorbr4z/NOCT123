# NOCT123

Витрина NFT-подарков и сервер оформления заказов. Сервер отдаёт витрину и API по одному адресу.

## Локальный запуск

На Linux в Bash из корня репозитория:

```bash
cd noct-backend
npm ci
NOCT_CHECKOUT_DEMO=1 npm start
```

На Windows в PowerShell из корня репозитория:

```powershell
cd noct-backend
npm ci
$env:NOCT_CHECKOUT_DEMO = '1'
npm start
```

Витрина открывается по адресу `http://127.0.0.1:3000/`. Команда `npm test` запускает проверки серверного API.

Исходники витрины находятся в `frontend/`. После изменений выполните `node scripts/build-frontend.cjs` из корня репозитория, чтобы обновить `NOCT.html`.

Настройки живого каталога хранятся в `noct-backend/.env`. Скопируйте [шаблон](noct-backend/.env.example) по [инструкции для Telegram](noct-backend/README.md#живой-каталог-telegram-без-оплаты).

Параметры оплаты Anore, выдачи Portals и развёртывания описаны в [инструкции бэкенда](noct-backend/README.md).

## Витрина компонентов

Запустите витрину из корня репозитория.

```bash
npm --prefix web ci
npm --prefix web run dev -- --port 3001
```

Откройте `http://127.0.0.1:3001/dev/ui`. Витрина работает отдельно от магазина и использует общие CSS-токены и стили компонентов из `frontend/`. Правила оформления описаны в [DESIGN.md](DESIGN.md).
