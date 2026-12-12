# Homero

Aplicativo Expo para organizar músicas locais, praticar acordes e reproduzir áudio sem conexão.

## Recursos

- Importação de arquivos de áudio do dispositivo e reprodução/pausa, navegação entre faixas, busca e remoção.
- Biblioteca e contagem de sessões salvas localmente no aparelho.
- Transposição dos acordes exibidos, ajuste de capotraste, repetição da faixa e metrônomo por vibração.
- Análise de acordes no próprio aparelho para WAV PCM (8/16/24/32 bits) e WAV float de 32 bits, com segmentos estimados a cada dois segundos.
- Controles de navegação entre Início, Biblioteca, Prática e Perfil.

## Limitações conhecidas

- MP3, M4A e outros formatos compatíveis podem ser reproduzidos, mas a análise offline atualmente aceita somente WAV PCM/float de 32 bits, até 30 MB. A análise usa espectro de frequências e estima tríades; áudio polifônico pode gerar acordes incorretos.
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
