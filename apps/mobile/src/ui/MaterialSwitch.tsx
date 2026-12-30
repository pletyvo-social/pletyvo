import type { ComponentType } from 'react'

/** Android's switch (MaterialSwitch.android.tsx). iPhones have React Native's, which is theirs. */
export const MaterialSwitch: ComponentType<{ on: boolean; disabled?: boolean }> = () => null
