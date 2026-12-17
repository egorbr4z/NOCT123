'use client';

import NumberFlow from '@number-flow/react';
import { useReducedMotion } from 'motion/react';
import Image from 'next/image';
import { useState } from 'react';
import gift from '../../../../frontend/assets/lolpop-12548.webp';
import { Badge, Button, Card, Input, Skeleton } from '../../../components/ui';
import { Toast } from '../../../components/toast';

export default function UiPage() {
  const [toast, setToast] = useState<string | null>(null);
  const reduced = useReducedMotion();

  return (
    <>
      <header className="ui-header">
        <div className="ui-wrap flex items-center justify-between">
          <span className="ui-brand">NOCT</span>
          <span className="ui-caption">Внутренняя витрина</span>
        </div>
      </header>
      <main className="ui-wrap ui-main">
        <h1 className="ui-heading ui-title">Компоненты</h1>
        <div className="ui-grid">
          <div className="ui-stack">
            <Card className="ui-section">
              <h2 className="ui-heading">Кнопки</h2>
              <div className="ui-row">
                <Button onClick={() => setToast('Подарок добавлен в избранное.')}>Показать уведомление</Button>
                <Button variant="secondary" asChild><a href="#inputs">К полям ввода</a></Button>
                <Button disabled>Недоступно</Button>
                <Button variant="secondary" disabled aria-busy>Проверяем…</Button>
              </div>
            </Card>
            <Card className="ui-section">
              <h2 className="ui-heading" id="inputs">Поля ввода</h2>
              <div className="ui-fields">
                <div className="ui-field">
                  <label className="ui-label" htmlFor="recipient">Получатель</label>
                  <Input id="recipient" placeholder="@username" autoComplete="off" />
                </div>
                <div className="ui-field">
                  <label className="ui-label" htmlFor="invalid-recipient">Ошибка ввода</label>
                  <Input id="invalid-recipient" defaultValue="имя" aria-invalid aria-describedby="recipient-error" />
                  <p className="ui-caption noct-error" id="recipient-error">Введи публичное имя пользователя Telegram.</p>
                </div>
              </div>
            </Card>
            <Card className="ui-section">
              <h2 className="ui-heading">Загрузка</h2>
              <div className="ui-skeleton-row" role="status" aria-label="Загружаем подарки">
                <Skeleton className="ui-skeleton-preview" />
                <div className="ui-skeleton-lines">
                  <Skeleton className="ui-skeleton-line" />
                  <Skeleton className="ui-skeleton-line" />
                </div>
              </div>
            </Card>
          </div>
          <div className="ui-stack">
            <Card className="ui-section">
              <h2 className="ui-heading">Карточка подарка</h2>
              <Card className="ui-gift">
                <div className="ui-preview">
                  <Image src={gift} alt="Коллекционный подарок Lol Pop" sizes="(max-width: 720px) 90vw, 420px" />
                </div>
                <div className="ui-gift-info">
                  <div className="ui-gift-line">
                    <h3 className="ui-label">Lol Pop #12548</h3>
                    <NumberFlow className="noct-number" locales="ru-RU" animated={!reduced} value={399}
                      format={{ style: 'currency', currency: 'RUB', maximumFractionDigits: 0 }} />
                  </div>
                  <div><Badge>Модель 1,5%</Badge></div>
                </div>
              </Card>
            </Card>
            <Card className="ui-section">
              <h2 className="ui-heading">Статусы</h2>
              <div className="ui-row">
                <Badge variant="success">Доставлен</Badge>
                <Badge variant="warning">Ожидает доставки</Badge>
              </div>
            </Card>
          </div>
        </div>
      </main>
      <Toast message={toast} dismiss={() => setToast(null)} />
    </>
  );
}
