export interface DictationLanguage {
  code: string;
  label: string;
  shortLabel: string;
}

/**
 * Add new dictation languages here without changing the chat UI.
 */
export const DICTATION_LANGUAGES: DictationLanguage[] = [
  { code: 'en-US', label: 'English (US)', shortLabel: 'EN' },
  { code: 'en-IN', label: 'English (India)', shortLabel: 'EN-IN' },
  { code: 'hi-IN', label: 'Hindi (हिन्दी)', shortLabel: 'HI' },
  { code: 'es-ES', label: 'Spanish (Español)', shortLabel: 'ES' },
  { code: 'fr-FR', label: 'French (Français)', shortLabel: 'FR' },
];
