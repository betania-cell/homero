# Homero

Aplicativo Expo para organizar músicas locais, praticar acordes e reproduzir áudio sem conexão.

## Recursos

- Importação de arquivos de áudio do dispositivo e reprodução/pausa, navegação entre faixas, busca e remoção.
- Biblioteca e contagem de sessões salvas localmente no aparelho.
- Transposição dos acordes exibidos, ajuste de capotraste, repetição da faixa e metrônomo por vibração.
- Análise de acordes no próprio aparelho para WAV PCM (8/16/24/32 bits) e WAV float de 32 bits, usando o módulo `src/audio/detector` (origem: repositório `detector-acordes`). Detecta maiores, menores, 7, 7M, m7, °, sus4, inversões (ex.: D/F#), tom da música, afinação da gravação e o **BPM**, que passa a ajustar o metrônomo; cada acorde recebe compasso e tempo.
- Controles de navegação entre Início, Biblioteca, Prática e Perfil.

## Limitações conhecidas

- MP3, M4A e outros formatos compatíveis podem ser reproduzidos, mas a análise offline atualmente aceita somente WAV PCM/float de 32 bits, até 30 MB. A análise ainda foi validada só com áudio sintético; gravações reais com voz e muitos instrumentos podem gerar acordes incorretos, e acordes com 9, 11 e 13 aparecem simplificados. Em músicas longas, a análise roda de uma vez e pode deixar o app lento por alguns segundos.
- A biblioteca inclui somente os arquivos importados pelo usuário. O APK não inclui gravações de músicas.
- Premium, conta e sincronização em nuvem não estão conectados e são indicados como indisponíveis no app.
- O capotraste é uma indicação de prática; não altera o áudio.

## Tecnologias

- React Native + Expo SDK 51
- `expo-av` para reprodução local
- `expo-document-picker` e `expo-file-system` para importar e guardar áudio
- AsyncStorage para persistir biblioteca e sessões

## Como rodar

```sh
npm ci
npm run test:audio
npx tsc --noEmit
npm run web
```

Para executar no Android ou iOS:

```sh
npx expo install --fix
npm run android
npm run ios
```

O workflow **Gerar APK (Android)** compila um APK de release em GitHub Actions. Após alterações nativas/de dependências, gere um APK novo para incluir os módulos Expo.
