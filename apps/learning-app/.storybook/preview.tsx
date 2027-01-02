/// <reference types="vite/client" />
import { useEffect } from 'react'
import type { Preview, ReactRenderer } from '@storybook/react-vite'
import locales from '@quri/contracts/locales'
import { withThemeByClassName } from '@storybook/addon-themes'

import '../src/index.css'
import { applyLocale, isLocale } from '../src/lib/i18n'
import { setCurrentLocale } from '../src/mocks/handlers/users'
import { LocaleProvider } from '../src/app/LocaleProvider'

const preview: Preview = {
  globalTypes: {
    locale: {
      name: 'Locale',
      description: 'Display locale',
      defaultValue: 'ja',
      toolbar: {
        icon: 'globe',
        // 言語マスタの全言語。辞書が無い言語は en 辞書へのフォールバックを目視確認できる
        items: locales.map((entry) => ({ value: entry.code, title: entry.local_label })),
        dynamicTitle: true,
      },
    },
  },
  decorators: [
    withThemeByClassName<ReactRenderer>({
      themes: {
        light: '',
        dark: 'dark',
      },
      defaultTheme: 'light',
    }),
    (Story, context) => {
      const raw = context.globals.locale ?? 'ja'
      const locale = isLocale(raw) ? raw : 'ja'
      // toolbar の locale を UI と MSW の content handler の両方に反映する。
      useEffect(() => {
        applyLocale(locale)
        setCurrentLocale(locale)
      }, [locale])
      return (
        <LocaleProvider>
          <Story />
        </LocaleProvider>
      )
    },
  ],
  parameters: {
    controls: {
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/i,
      },
    },
    layout: 'centered',
    // iOS 固有の挙動（dvh / safe-area / 仮想キーボード）は再現しないため、実機か iOS Simulator で確かめる。
    viewport: {
      options: {
        smallPhone: { name: '小さいスマホ (320×568)', styles: { width: '320px', height: '568px' } },
        iphoneSE: { name: 'iPhone SE (375×667)', styles: { width: '375px', height: '667px' } },
        iphonePro: { name: 'iPhone Pro (390×844)', styles: { width: '390px', height: '844px' } },
        tablet: { name: 'タブレット (768×1024)', styles: { width: '768px', height: '1024px' } },
        // canvas 幅を固定しないと、デスクトップ用 Story がモバイル配置になる
        desktop: { name: 'デスクトップ (1280×800)', styles: { width: '1280px', height: '800px' } },
        desktopShort: {
          name: 'デスクトップ・低い window (1280×560)',
          styles: { width: '1280px', height: '560px' },
        },
      },
    },
  },
}
export default preview
