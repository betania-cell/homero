import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Modal,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  Vibration,
  View,
  useWindowDimensions,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import { Audio, AVPlaybackStatus } from 'expo-av';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { analyzePcmWav, ChordSegment } from './src/audio/chordAnalyzer';

type Song = {
  id: string;
  title: string;
  artist: string;
  style: string;
  key: string;
  bpm: number;
  accent: string;
  uri: string;
  durationSeconds: number;
  chords: ChordSegment[];
};

type Tab = 'Início' | 'Biblioteca' | 'Prática' | 'Perfil';
type QuickAction = 'Tom' | 'Capotraste' | 'Loop' | 'Metrônomo';
type LoadedSound = { songId: string; sound: Audio.Sound };

const LIBRARY_STORAGE_KEY = 'homero.library.v1';
const SESSION_STORAGE_KEY = 'homero.sessions.v1';
const MAX_IMPORT_BYTES = 100 * 1024 * 1024;
const MAX_ANALYSIS_BYTES = 30 * 1024 * 1024;
const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NOTES: Record<string, string> = { Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#', Bb: 'A#' };
const QUICK_ACTIONS: { label: QuickAction; icon: string; color: string }[] = [
  { label: 'Tom', icon: 'music-note', color: '#8b5cf6' },
  { label: 'Capotraste', icon: 'guitar-pick', color: '#22c55e' },
  { label: 'Loop', icon: 'repeat', color: '#f59e0b' },
  { label: 'Metrônomo', icon: 'metronome', color: '#38bdf8' },
];

function transposeNote(note: string, semitones: number): string {
  const root = FLAT_NOTES[note] ?? note;
  const index = NOTES.indexOf(root);
  if (index < 0) return note;
  return NOTES[((index + semitones) % 12 + 12) % 12];
}

function transposeChord(chord: string, semitones: number): string {
  const match = chord.match(/^([A-G](?:#|b)?)([^/]*)(?:\/([A-G](?:#|b)?))?$/);
  if (!match) return chord;
  const [, root, quality, bass] = match;
  if (NOTES.indexOf(FLAT_NOTES[root] ?? root) < 0) return chord;
  const bassPart = bass ? `/${transposeNote(bass, semitones)}` : '';
  return `${transposeNote(root, semitones)}${quality}${bassPart}`;
}

function formatTime(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  return `${Math.floor(safeSeconds / 60)}:${String(safeSeconds % 60).padStart(2, '0')}`;
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function isStoredSong(value: unknown): value is Song {
  if (!value || typeof value !== 'object') return false;
  const song = value as Record<string, unknown>;
  return (
    typeof song.id === 'string' &&
    typeof song.title === 'string' &&
    typeof song.uri === 'string' &&
    typeof song.artist === 'string' &&
    typeof song.style === 'string' &&
    typeof song.key === 'string' &&
    typeof song.bpm === 'number' &&
    typeof song.durationSeconds === 'number' &&
    Array.isArray(song.chords) &&
    song.chords.every((segment) => {
      if (!segment || typeof segment !== 'object') return false;
      const chord = segment as Record<string, unknown>;
      return (
        typeof chord.startSeconds === 'number' &&
        typeof chord.confidence === 'number' &&
        (typeof chord.chord === 'string' || chord.chord === null)
      );
    })
  );
}

function decodeBase64(value: string): ArrayBuffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const output = new Uint8Array(Math.floor((value.length * 3) / 4) - padding);
  let accumulator = 0;
  let bits = 0;
  let index = 0;

  for (const character of value) {
    if (character === '=') break;
    const digit = alphabet.indexOf(character);
    if (digit < 0) continue;
    accumulator = (accumulator << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output[index] = (accumulator >> bits) & 0xff;
      index += 1;
    }
  }

  return output.buffer;
}

export default function App() {
  const { width } = useWindowDimensions();
  const isCompact = width < 760;
  const [songs, setSongs] = useState<Song[]>([]);
  const [activeSong, setActiveSong] = useState<Song | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>('Início');
  const [query, setQuery] = useState('');
  const [genre, setGenre] = useState('Todos');
  const [notice, setNotice] = useState('');
  const [isReady, setIsReady] = useState(false);
  const [canPersist, setCanPersist] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [positionSeconds, setPositionSeconds] = useState(0);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [transposeBy, setTransposeBy] = useState(0);
  const [capo, setCapo] = useState(0);
  const [bpm, setBpm] = useState(100);
  const [loop, setLoop] = useState(false);
  const [metronome, setMetronome] = useState(false);
  const [modalAction, setModalAction] = useState<QuickAction | null>(null);
  const [sessions, setSessions] = useState(0);
  const [timelineWidth, setTimelineWidth] = useState(1);
  const soundRef = useRef<LoadedSound | null>(null);

  useEffect(() => {
    let mounted = true;
    const restoreLocalData = async () => {
      try {
        const [storedLibrary, storedSessions] = await Promise.all([
          AsyncStorage.getItem(LIBRARY_STORAGE_KEY),
          AsyncStorage.getItem(SESSION_STORAGE_KEY),
        ]);
        const parsed: unknown = storedLibrary ? JSON.parse(storedLibrary) : [];
        if (!Array.isArray(parsed)) throw new Error('A biblioteca salva está inválida.');
        const validSongs = parsed.filter(isStoredSong);
        const availableSongs = await Promise.all(
          validSongs.map(async (song) => {
            const info = await FileSystem.getInfoAsync(song.uri);
            return info.exists ? song : null;
          })
        );
        if (!mounted) return;
        const localSongs = availableSongs.filter((song): song is Song => song !== null);
        setSongs(localSongs);
        setActiveSong(localSongs[0] ?? null);
        setSessions(Math.max(0, Number(storedSessions) || 0));
        setCanPersist(true);
      } catch (error) {
        if (mounted) setNotice(`Não foi possível carregar os dados locais: ${getErrorMessage(error, 'erro de leitura')}`);
      } finally {
        if (mounted) setIsReady(true);
      }
    };

    void restoreLocalData();
    void Audio.setAudioModeAsync({ playsInSilentModeIOS: true, shouldDuckAndroid: true }).catch((error: unknown) => {
      if (mounted) setNotice(`Não foi possível preparar o áudio: ${getErrorMessage(error, 'erro de configuração')}`);
    });

    return () => {
      mounted = false;
      const loaded = soundRef.current;
      soundRef.current = null;
      if (loaded) void loaded.sound.unloadAsync().catch((error: unknown) => console.warn('Falha ao liberar o áudio:', error));
    };
  }, []);

  useEffect(() => {
    if (!isReady || !canPersist) return;
    AsyncStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(songs)).catch((error: unknown) => {
      setNotice(`Não foi possível salvar a biblioteca: ${getErrorMessage(error, 'erro de gravação')}`);
    });
  }, [canPersist, isReady, songs]);

  useEffect(() => {
    if (!isReady || !canPersist) return;
    AsyncStorage.setItem(SESSION_STORAGE_KEY, String(sessions)).catch((error: unknown) => {
      setNotice(`Não foi possível salvar as sessões: ${getErrorMessage(error, 'erro de gravação')}`);
    });
  }, [canPersist, isReady, sessions]);

  useEffect(() => {
    if (!metronome) return;
    const tick = () => Vibration.vibrate(45);
    tick();
    const interval = setInterval(tick, 60000 / bpm);
    return () => {
      clearInterval(interval);
      Vibration.cancel();
    };
  }, [bpm, metronome]);

  useEffect(() => {
    const loaded = soundRef.current;
    if (!loaded || loaded.songId === activeSong?.id) return;
    soundRef.current = null;
    setIsPlaying(false);
    setPositionSeconds(0);
    void loaded.sound.unloadAsync().catch((error: unknown) => {
      setNotice(`Não foi possível fechar a faixa anterior: ${getErrorMessage(error, 'erro de áudio')}`);
    });
  }, [activeSong?.id]);

  const filteredSongs = useMemo(() => {
    const term = query.trim().toLowerCase();
    return songs.filter((song) => {
      const genreMatches = genre === 'Todos' || song.style === genre;
      const queryMatches =
        !term || [song.title, song.artist, song.style, song.key].some((value) => value.toLowerCase().includes(term));
      return genreMatches && queryMatches;
    });
  }, [genre, query, songs]);

  const genres = useMemo(() => ['Todos', ...new Set(songs.map((song) => song.style))], [songs]);
  const currentKey = activeSong?.key ?? '—';
  const chordIndex = activeSong
    ? activeSong.chords.findIndex((segment, index) => {
        const nextStart = activeSong.chords[index + 1]?.startSeconds ?? Number.POSITIVE_INFINITY;
        return positionSeconds >= segment.startSeconds && positionSeconds < nextStart;
      })
    : -1;
  const currentChord = chordIndex >= 0 ? activeSong?.chords[chordIndex]?.chord : null;
  const nextChord = chordIndex >= 0
    ? activeSong?.chords.slice(chordIndex + 1).find((segment) => segment.chord)?.chord
    : activeSong?.chords.find((segment) => segment.chord)?.chord;

  const stopAndUnload = async () => {
    const loaded = soundRef.current;
    soundRef.current = null;
    setIsPlaying(false);
    if (loaded) {
      try {
        await loaded.sound.stopAsync();
        await loaded.sound.unloadAsync();
      } catch (error) {
        setNotice(`Não foi possível parar a faixa: ${getErrorMessage(error, 'erro de áudio')}`);
      }
    }
  };

  const selectSong = (song: Song) => {
    void stopAndUnload();
    setActiveSong(song);
    setPositionSeconds(0);
    setDurationSeconds(song.durationSeconds);
    setTransposeBy(0);
    setCapo(0);
    setActiveTab('Prática');
    setNotice(`${song.title} selecionada.`);
  };

  const changeSong = (direction: number) => {
    if (!songs.length || !activeSong) {
      setNotice('Adicione uma faixa de áudio à biblioteca primeiro.');
      return;
    }
    const currentIndex = songs.findIndex((song) => song.id === activeSong.id);
    const nextIndex = (currentIndex + direction + songs.length) % songs.length;
    selectSong(songs[nextIndex]);
  };

  const importAudio = async () => {
    try {
      const selection = await DocumentPicker.getDocumentAsync({
        type: 'audio/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (selection.canceled) return;
      const asset = selection.assets[0];
      if (!asset) throw new Error('O arquivo selecionado não está disponível.');
      if (asset.size && asset.size > MAX_IMPORT_BYTES) throw new Error('O limite para importar áudio é 100 MB.');
      if (!FileSystem.documentDirectory) throw new Error('O armazenamento local não está disponível neste dispositivo.');

      const folder = `${FileSystem.documentDirectory}homero-audio/`;
      await FileSystem.makeDirectoryAsync(folder, { intermediates: true });
      const extension = asset.name.match(/\.[a-z0-9]{1,8}$/i)?.[0].toLowerCase() ?? '.audio';
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const uri = `${folder}${id}${extension}`;
      await FileSystem.copyAsync({ from: asset.uri, to: uri });

      const title = asset.name.replace(/\.[^.]+$/, '') || asset.name;
      const importedSong: Song = {
        id,
        title,
        artist: 'Arquivo local',
        style: 'Áudio',
        key: '—',
        bpm: 100,
        accent: '#8b5cf6',
        uri,
        durationSeconds: 0,
        chords: [],
      };
      setSongs((current) => [...current, importedSong]);
      setActiveSong(importedSong);
      setActiveTab('Prática');
      setPositionSeconds(0);
      setDurationSeconds(0);
      setNotice(`${title} foi adicionado à biblioteca local.`);
    } catch (error) {
      setNotice(`Não foi possível importar o áudio: ${getErrorMessage(error, 'erro de leitura')}`);
    }
  };

  const analyzeActiveAudio = async () => {
    if (!activeSong) {
      setNotice('Adicione uma faixa de áudio primeiro.');
      return;
    }
    if (!activeSong.uri.toLowerCase().endsWith('.wav')) {
      setNotice('A análise offline aceita WAV PCM. Outros formatos podem tocar, mas não são analisados.');
      return;
    }

    setIsAnalyzing(true);
    try {
      const info = await FileSystem.getInfoAsync(activeSong.uri, { size: true });
      if (!info.exists) throw new Error('O arquivo não está mais no armazenamento local.');
      if (info.size && info.size > MAX_ANALYSIS_BYTES) throw new Error('A análise offline está limitada a arquivos WAV de 30 MB.');
      const base64 = await FileSystem.readAsStringAsync(activeSong.uri, {
        encoding: FileSystem.EncodingType.Base64,
      });
      const analysis = analyzePcmWav(decodeBase64(base64));
      const analyzedSong = {
        ...activeSong,
        durationSeconds: analysis.durationSeconds,
        key: analysis.key ?? '—',
        bpm: analysis.bpm ? Math.max(40, Math.min(240, analysis.bpm)) : activeSong.bpm,
        chords: analysis.chords,
      };
      setSongs((current) => current.map((song) => (song.id === analyzedSong.id ? analyzedSong : song)));
      setActiveSong(analyzedSong);
      setDurationSeconds(analysis.durationSeconds);
      if (analysis.bpm) setBpm(analyzedSong.bpm);
      setNotice(
        analysis.chords.some((segment) => segment.chord)
          ? `Análise WAV concluída (${analysis.sampleRate} Hz). A detecção é estimada e pode errar em áudio polifônico.`
          : 'A análise não encontrou acordes com confiança suficiente.'
      );
    } catch (error) {
      setNotice(`Não foi possível analisar o WAV: ${getErrorMessage(error, 'formato de áudio incompatível')}`);
    } finally {
      setIsAnalyzing(false);
    }
  };

  const togglePlayback = async () => {
    if (!activeSong) {
      setNotice('Adicione uma faixa de áudio à biblioteca para reproduzir.');
      return;
    }
    try {
      let loaded = soundRef.current;
      if (!loaded || loaded.songId !== activeSong.id) {
        if (loaded) await stopAndUnload();
        const created = await Audio.Sound.createAsync(
          { uri: activeSong.uri },
          { shouldPlay: false, isLooping: loop },
          (status: AVPlaybackStatus) => {
            if (!status.isLoaded) return;
            setPositionSeconds(status.positionMillis / 1000);
            if (status.durationMillis) setDurationSeconds(status.durationMillis / 1000);
            if (status.didJustFinish) setIsPlaying(false);
          }
        );
        loaded = { songId: activeSong.id, sound: created.sound };
        soundRef.current = loaded;
      }

      if (isPlaying) {
        await loaded.sound.pauseAsync();
        setIsPlaying(false);
      } else {
        await loaded.sound.playAsync();
        setIsPlaying(true);
      }
    } catch (error) {
      setIsPlaying(false);
      setNotice(`Não foi possível reproduzir este arquivo: ${getErrorMessage(error, 'formato de áudio incompatível')}`);
    }
  };

  const seekTo = async (locationX: number) => {
    const duration = durationSeconds || activeSong?.durationSeconds || 0;
    if (!duration) {
      setNotice('A duração ficará disponível quando a faixa começar a tocar.');
      return;
    }
    const nextPosition = Math.max(0, Math.min(duration, (locationX / timelineWidth) * duration));
    try {
      const loaded = soundRef.current;
      if (loaded && loaded.songId === activeSong?.id) await loaded.sound.setPositionAsync(nextPosition * 1000);
      setPositionSeconds(nextPosition);
    } catch (error) {
      setNotice(`Não foi possível avançar na faixa: ${getErrorMessage(error, 'erro de áudio')}`);
    }
  };

  const toggleLoop = async () => {
    const nextLoop = !loop;
    setLoop(nextLoop);
    try {
      const loaded = soundRef.current;
      if (loaded && loaded.songId === activeSong?.id) await loaded.sound.setIsLoopingAsync(nextLoop);
      setNotice(`Loop ${nextLoop ? 'ativado' : 'desativado'}.`);
    } catch (error) {
      setNotice(`Não foi possível alterar o loop: ${getErrorMessage(error, 'erro de áudio')}`);
    }
  };

  const toggleMetronome = () => {
    const nextMetronome = !metronome;
    setMetronome(nextMetronome);
    setNotice(`Metrônomo tátil ${nextMetronome ? `ativado em ${bpm} BPM` : 'desativado'}.`);
  };

  const openAction = (action: QuickAction) => {
    if (action === 'Loop') {
      void toggleLoop();
      return;
    }
    setModalAction(action);
  };

  const startSession = () => {
    if (!activeSong) {
      setNotice('Importe uma faixa de áudio para começar uma sessão.');
      void importAudio();
      return;
    }
    setSessions((value) => value + 1);
    setPositionSeconds(0);
    setActiveTab('Prática');
    setNotice(`Sessão iniciada com ${activeSong.title}.`);
  };

  const removeSong = (song: Song) => {
    Alert.alert('Remover música', `Remover "${song.title}" deste dispositivo?`, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Remover',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              if (activeSong?.id === song.id) await stopAndUnload();
              await FileSystem.deleteAsync(song.uri, { idempotent: true });
              setSongs((current) => current.filter((item) => item.id !== song.id));
              if (activeSong?.id === song.id) {
                const next = songs.find((item) => item.id !== song.id) ?? null;
                setActiveSong(next);
              }
              setNotice(`${song.title} removida do dispositivo.`);
            } catch (error) {
              setNotice(`Não foi possível remover a música: ${getErrorMessage(error, 'erro de armazenamento')}`);
            }
          })();
        },
      },
    ]);
  };

  const renderPlayer = () => (
    <View style={styles.playerCard}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Player offline</Text>
        <TouchableOpacity style={styles.ghostButton} onPress={() => setNotice('A sincronização em nuvem não está disponível no modo offline.')}>
          <Text style={styles.ghostButtonText}>Sincronizar</Text>
        </TouchableOpacity>
      </View>
      {activeSong ? (
        <>
          <View style={styles.playerHeader}>
            <View style={styles.songInfo}>
              <Text style={styles.songStyle}>{activeSong.style}</Text>
              <Text style={styles.songTitle}>{activeSong.title}</Text>
              <Text style={styles.songArtist}>{activeSong.artist}</Text>
            </View>
            <View style={styles.scoreBadge}><Text style={styles.scoreText}>LOCAL</Text></View>
          </View>
          <View style={styles.playerMetaRow}>
            <View style={styles.metaPill}><Text style={styles.metaLabel}>Tom</Text><Text style={styles.metaValue}>{transposeChord(currentKey, transposeBy)}</Text></View>
            <View style={styles.metaPill}><Text style={styles.metaLabel}>Capo</Text><Text style={styles.metaValue}>{capo}</Text></View>
            <View style={styles.metaPill}><Text style={styles.metaLabel}>BPM</Text><Text style={styles.metaValue}>{bpm}</Text></View>
          </View>
          <View style={styles.timelineBlock}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Avançar ou retroceder na faixa"
              onLayout={(event) => setTimelineWidth(Math.max(1, event.nativeEvent.layout.width))}
              onPress={(event) => void seekTo(event.nativeEvent.locationX)}
              style={styles.timelineTrack}
            >
              <View style={[styles.timelineProgress, { width: `${durationSeconds ? Math.min(100, (positionSeconds / durationSeconds) * 100) : 0}%` }]} />
            </TouchableOpacity>
            <View style={styles.timelineLabels}>
              <Text style={styles.timelineText}>{formatTime(positionSeconds)}</Text>
              <Text style={styles.timelineText}>{formatTime(durationSeconds || activeSong.durationSeconds)}</Text>
            </View>
          </View>
          <View style={styles.controlsRow}>
            <TouchableOpacity accessibilityLabel="Faixa anterior" style={styles.controlButton} onPress={() => changeSong(-1)}>
              <MaterialCommunityIcons name="skip-previous" size={24} color="#f8fafc" />
            </TouchableOpacity>
            <TouchableOpacity accessibilityLabel={isPlaying ? 'Pausar' : 'Reproduzir'} style={styles.playButton} onPress={() => void togglePlayback()}>
              <MaterialCommunityIcons name={isPlaying ? 'pause' : 'play'} size={28} color="#08111c" />
            </TouchableOpacity>
            <TouchableOpacity accessibilityLabel="Próxima faixa" style={styles.controlButton} onPress={() => changeSong(1)}>
              <MaterialCommunityIcons name="skip-next" size={24} color="#f8fafc" />
            </TouchableOpacity>
          </View>
          <Text style={styles.demoNote}>
            {activeSong.chords.length ? 'Acordes estimados localmente a partir do WAV.' : 'Reprodução local; análise de acordes disponível para WAV PCM.'}
          </Text>
          <View style={styles.chordPanel}>
            <View style={styles.chordHeader}>
              <View>
                <Text style={styles.chordLabel}>{currentChord ? 'Acorde atual · próximo' : 'Análise de acordes'}</Text>
                <View style={styles.chordRow}>
                  <Text style={styles.chordMain}>{currentChord ? transposeChord(currentChord, transposeBy) : '—'}</Text>
                  {nextChord ? <Text style={styles.chordSmall}>{transposeChord(nextChord, transposeBy)}</Text> : null}
                </View>
              </View>
              <TouchableOpacity style={[styles.ghostButton, isAnalyzing && styles.disabledButton]} onPress={() => void analyzeActiveAudio()} disabled={isAnalyzing}>
                <Text style={styles.ghostButtonText}>{isAnalyzing ? 'Analisando…' : 'Analisar WAV'}</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.demoNote}>Detecção aproximada de tríades; áudio mixado pode produzir resultados incorretos.</Text>
          </View>
        </>
      ) : (
        <View style={styles.emptyState}>
          <MaterialCommunityIcons name="music-note-plus" size={34} color="#8b5cf6" />
          <Text style={styles.emptyTitle}>Sua biblioteca está vazia</Text>
          <Text style={styles.profileText}>Importe uma faixa do dispositivo para reproduzir offline e analisar arquivos WAV PCM.</Text>
          <TouchableOpacity style={styles.primaryButton} onPress={() => void importAudio()}>
            <Text style={styles.primaryButtonText}>Importar áudio</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );

  const renderLibrary = () => (
    <View style={styles.panel}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Biblioteca local</Text>
        <TouchableOpacity style={styles.ghostButton} onPress={() => void importAudio()}>
          <Text style={styles.ghostButtonText}>+ Áudio</Text>
        </TouchableOpacity>
      </View>
      <View style={styles.searchRow}>
        <MaterialCommunityIcons name="magnify" size={20} color="#9ca3af" />
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Buscar música, artista ou tom"
          placeholderTextColor="#94a3b8"
        />
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.genreList}>
        {genres.map((item) => (
          <TouchableOpacity key={item} onPress={() => setGenre(item)} style={[styles.genreChip, genre === item && styles.genreChipActive]}>
            <Text style={genre === item ? styles.genreChipTextActive : styles.genreChipText}>{item}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
      <View style={styles.songList}>
        {filteredSongs.length ? filteredSongs.map((song) => (
          <View key={song.id} style={[styles.songItem, song.id === activeSong?.id && styles.songItemActive]}>
            <TouchableOpacity style={styles.songPick} onPress={() => selectSong(song)}>
              <View style={[styles.songDot, { backgroundColor: song.accent }]} />
              <View style={styles.songSummary}>
                <Text style={styles.songListTitle}>{song.title}</Text>
                <Text style={styles.songListMeta}>{song.artist} · {song.style}{song.key !== '—' ? ` · ${transposeChord(song.key, transposeBy)}` : ''}</Text>
              </View>
              <MaterialCommunityIcons name="chevron-right" size={22} color="#94a3b8" />
            </TouchableOpacity>
            <TouchableOpacity accessibilityLabel={`Remover ${song.title}`} style={styles.removeButton} onPress={() => removeSong(song)}>
              <MaterialCommunityIcons name="delete-outline" size={20} color="#f87171" />
            </TouchableOpacity>
          </View>
        )) : (
          <Text style={styles.emptyText}>{songs.length ? 'Nenhuma música encontrada.' : 'Importe um áudio para começar sua biblioteca.'}</Text>
        )}
      </View>
    </View>
  );

  const renderHome = () => (
    <>
      <View style={[styles.heroCard, isCompact && styles.heroCardCompact]}>
        <View style={styles.heroTextWrap}>
          <Text style={styles.kicker}>Seu estúdio musical</Text>
          <Text style={styles.heroTitle}>Pratique acordes em qualquer tom.</Text>
          <Text style={styles.profileText}>Músicas e sessões ficam neste dispositivo.</Text>
        </View>
        <TouchableOpacity style={styles.primaryButton} onPress={startSession}>
          <Text style={styles.primaryButtonText}>Nova sessão</Text>
        </TouchableOpacity>
      </View>
      <View style={styles.statsRow}>
        {[
          { label: 'Músicas', value: String(songs.length) },
          { label: 'Tom atual', value: transposeChord(currentKey, transposeBy) },
          { label: 'Sessões', value: String(sessions) },
        ].map((stat) => (
          <View key={stat.label} style={styles.statCard}>
            <Text style={styles.statValue}>{stat.value}</Text>
            <Text style={styles.statLabel}>{stat.label}</Text>
          </View>
        ))}
      </View>
      <View style={[styles.mainGrid, isCompact && styles.mainGridCompact]}>
        <View style={[styles.playerColumn, isCompact && styles.fullWidth]}>{renderPlayer()}</View>
        <View style={[styles.sidePanel, isCompact && styles.fullWidth]}>
          <View style={styles.panel}>
            <Text style={styles.sectionTitle}>Ações rápidas</Text>
            <View style={styles.quickActionsGrid}>
              {QUICK_ACTIONS.map((action) => (
                <TouchableOpacity
                  key={action.label}
                  style={[styles.quickActionItem, ((action.label === 'Loop' && loop) || (action.label === 'Metrônomo' && metronome)) && styles.quickActionActive]}
                  onPress={() => openAction(action.label)}
                >
                  <View style={[styles.quickActionIcon, { backgroundColor: `${action.color}22` }]}>
                    <MaterialCommunityIcons name={action.icon as 'music-note'} size={20} color={action.color} />
                  </View>
                  <Text style={styles.quickActionLabel}>{action.label}</Text>
                  <Text style={styles.quickActionState}>
                    {action.label === 'Loop' ? (loop ? 'Ativo' : 'Desativado')
                      : action.label === 'Metrônomo' ? (metronome ? `${bpm} BPM · ativo` : `${bpm} BPM`)
                        : action.label === 'Tom' ? transposeChord(currentKey, transposeBy)
                          : String(capo)}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
          {renderLibrary()}
        </View>
      </View>
      <View style={styles.genreSection}>
        <Text style={styles.sectionTitle}>Sua música, sem nuvem</Text>
        <Text style={styles.profileText}>Importe arquivos locais. WAV PCM pode ser analisado no próprio aparelho.</Text>
        <TouchableOpacity style={styles.primaryButton} onPress={() => void importAudio()}>
          <Text style={styles.primaryButtonText}>Adicionar áudio</Text>
        </TouchableOpacity>
      </View>
    </>
  );

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={[styles.shell, Platform.OS === 'web' && styles.webShell]}>
          <View style={styles.topBar}>
            <View style={styles.logoWrap}><Text style={styles.logo}>H</Text></View>
            <Text style={styles.brand}>HOMERO</Text>
            <TouchableOpacity style={styles.premiumButton} onPress={() => setNotice('Premium exige conta e pagamento online; não está disponível no modo offline.')}>
              <Text style={styles.premiumText}>Premium</Text>
            </TouchableOpacity>
          </View>
          {notice ? (
            <TouchableOpacity accessibilityRole="button" style={styles.notice} onPress={() => setNotice('')}>
              <Text style={styles.noticeText}>{notice}  ×</Text>
            </TouchableOpacity>
          ) : null}
          {!isReady ? <Text style={styles.profileText}>Carregando biblioteca local…</Text> : null}
          {activeTab === 'Início' ? renderHome() : null}
          {activeTab === 'Biblioteca' ? renderLibrary() : null}
          {activeTab === 'Prática' ? renderPlayer() : null}
          {activeTab === 'Prática' ? (
            <View style={styles.panel}>
              <Text style={styles.sectionTitle}>Ajustes da prática</Text>
              <View style={styles.quickActionsGrid}>
                {QUICK_ACTIONS.map((action) => (
                  <TouchableOpacity key={action.label} style={styles.quickActionItem} onPress={() => openAction(action.label)}>
                    <Text style={styles.quickActionLabel}>{action.label}</Text>
                    <Text style={styles.quickActionState}>
                      {action.label === 'Tom' ? transposeChord(currentKey, transposeBy)
                        : action.label === 'Capotraste' ? String(capo)
                          : action.label === 'Loop' ? (loop ? 'Ativo' : 'Desativado')
                            : metronome ? `${bpm} BPM · ativo` : `${bpm} BPM`}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TouchableOpacity style={styles.primaryButton} onPress={startSession}>
                <Text style={styles.primaryButtonText}>Nova sessão</Text>
              </TouchableOpacity>
            </View>
          ) : null}
          {activeTab === 'Perfil' ? (
            <View style={styles.panel}>
              <Text style={styles.sectionTitle}>Perfil neste dispositivo</Text>
              <Text style={styles.profileTitle}>Seu espaço musical</Text>
              <Text style={styles.profileText}>Músicas locais: {songs.length}</Text>
              <Text style={styles.profileText}>Sessões iniciadas: {sessions}</Text>
              <Text style={styles.profileText}>Não há conta, sincronização em nuvem ou assinatura Premium configuradas.</Text>
              <TouchableOpacity style={styles.primaryButton} onPress={() => setNotice('Seus áudios e sessões são armazenados apenas neste dispositivo.')}>
                <Text style={styles.primaryButtonText}>Ver estado dos dados</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>
      </ScrollView>
      <View style={styles.bottomNav}>
        {([
          { label: 'Início', icon: 'home' },
          { label: 'Biblioteca', icon: 'playlist-music' },
          { label: 'Prática', icon: 'guitar-acoustic' },
          { label: 'Perfil', icon: 'account' },
        ] as const).map((tab) => (
          <TouchableOpacity key={tab.label} style={styles.navItem} onPress={() => { setActiveTab(tab.label); setNotice(''); }}>
            <MaterialCommunityIcons name={tab.icon} size={20} color={activeTab === tab.label ? '#8b5cf6' : '#94a3b8'} />
            <Text style={activeTab === tab.label ? styles.navTextActive : styles.navText}>{tab.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <Modal transparent visible={modalAction !== null} animationType="fade" onRequestClose={() => setModalAction(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.sectionTitle}>
              {modalAction === 'Tom' ? 'Ajustar tom' : modalAction === 'Capotraste' ? 'Ajustar capotraste' : 'Metrônomo tátil'}
            </Text>
            <Text style={styles.modalDescription}>
              {modalAction === 'Tom' ? 'Transponha os acordes exibidos.'
                : modalAction === 'Capotraste' ? 'Ajuste a posição indicada para o capotraste.'
                  : 'Toques por vibração, mesmo sem conexão à internet.'}
            </Text>
            <View style={styles.adjustRow}>
              <TouchableOpacity
                accessibilityLabel="Diminuir valor"
                style={styles.adjustButton}
                onPress={() => modalAction === 'Tom'
                  ? setTransposeBy((value) => Math.max(-11, value - 1))
                  : modalAction === 'Capotraste'
                    ? setCapo((value) => Math.max(0, value - 1))
                    : setBpm((value) => Math.max(40, value - 1))}
              >
                <Text style={styles.adjustText}>−</Text>
              </TouchableOpacity>
              <Text style={styles.adjustValue}>
                {modalAction === 'Tom' ? `${transposeChord(currentKey, transposeBy)} (${transposeBy > 0 ? '+' : ''}${transposeBy})`
                  : modalAction === 'Capotraste' ? String(capo) : `${bpm} BPM`}
              </Text>
              <TouchableOpacity
                accessibilityLabel="Aumentar valor"
                style={styles.adjustButton}
                onPress={() => modalAction === 'Tom'
                  ? setTransposeBy((value) => Math.min(11, value + 1))
                  : modalAction === 'Capotraste'
                    ? setCapo((value) => Math.min(12, value + 1))
                    : setBpm((value) => Math.min(240, value + 1))}
              >
                <Text style={styles.adjustText}>+</Text>
              </TouchableOpacity>
            </View>
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.ghostButton}
                onPress={() => {
                  if (modalAction === 'Tom') setTransposeBy(0);
                  else if (modalAction === 'Capotraste') setCapo(0);
                  else setBpm(100);
                }}
              >
                <Text style={styles.ghostButtonText}>Restaurar</Text>
              </TouchableOpacity>
              {modalAction === 'Metrônomo' ? (
                <TouchableOpacity style={styles.ghostButton} onPress={toggleMetronome}>
                  <Text style={styles.ghostButtonText}>{metronome ? 'Desativar' : 'Ativar'}</Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity style={styles.primaryButton} onPress={() => setModalAction(null)}>
                <Text style={styles.primaryButtonText}>Concluído</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#08111c' },
  container: { paddingBottom: 110 },
  shell: { flex: 1, paddingHorizontal: 16, paddingTop: 18, backgroundColor: '#08111c', gap: 16 },
  webShell: { maxWidth: 1200, alignSelf: 'center', width: '100%' },
  topBar: { flexDirection: 'row', alignItems: 'center', marginBottom: 2 },
  logoWrap: { width: 42, height: 42, borderRadius: 14, backgroundColor: '#8b5cf6', alignItems: 'center', justifyContent: 'center' },
  logo: { color: '#fff', fontWeight: '700', fontSize: 22 },
  brand: { flex: 1, marginLeft: 12, color: '#f8fafc', fontSize: 18, fontWeight: '700', letterSpacing: 1.2 },
  premiumButton: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999, backgroundColor: '#172033', borderWidth: 1, borderColor: '#2a3654' },
  premiumText: { color: '#f8fafc', fontWeight: '700', fontSize: 12 },
  notice: { backgroundColor: '#1d2d47', padding: 12, borderRadius: 12 },
  noticeText: { color: '#e2e8f0', fontSize: 13 },
  heroCard: { backgroundColor: '#111c2d', borderColor: '#24324f', borderWidth: 1, borderRadius: 22, padding: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  heroCardCompact: { flexDirection: 'column', alignItems: 'flex-start' },
  heroTextWrap: { flex: 1 },
  kicker: { color: '#8b5cf6', fontSize: 12, fontWeight: '700', letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 8 },
  heroTitle: { color: '#f8fafc', fontSize: 26, fontWeight: '800', maxWidth: 360 },
  primaryButton: { backgroundColor: '#8b5cf6', paddingHorizontal: 18, paddingVertical: 12, borderRadius: 14, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start', marginTop: 10 },
  primaryButtonText: { color: '#fff', fontWeight: '700' },
  statsRow: { flexDirection: 'row', marginBottom: 2, gap: 12 },
  statCard: { flex: 1, backgroundColor: '#121d2d', borderWidth: 1, borderColor: '#1e2d46', borderRadius: 18, paddingVertical: 18, paddingHorizontal: 14 },
  statValue: { color: '#f8fafc', fontWeight: '800', fontSize: 24, marginBottom: 4 },
  statLabel: { color: '#94a3b8', fontSize: 12 },
  mainGrid: { flexDirection: 'row', gap: 16, marginBottom: 2, alignItems: 'flex-start' },
  mainGridCompact: { flexDirection: 'column' },
  playerColumn: { flex: 1.5 },
  fullWidth: { width: '100%' },
  playerCard: { flex: 1, backgroundColor: '#101b2c', borderRadius: 24, borderWidth: 1, borderColor: '#20314b', padding: 18, marginBottom: 16 },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  sectionTitle: { color: '#f8fafc', fontWeight: '700', fontSize: 16 },
  ghostButton: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, backgroundColor: '#1a2b44' },
  ghostButtonText: { color: '#dbeafe', fontSize: 12, fontWeight: '700' },
  playerHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 },
  songInfo: { flex: 1, paddingRight: 8 },
  songStyle: { color: '#8b5cf6', fontSize: 12, textTransform: 'uppercase', letterSpacing: 1.2, fontWeight: '700', marginBottom: 4 },
  songTitle: { color: '#f8fafc', fontSize: 25, fontWeight: '800' },
  songArtist: { color: '#94a3b8', fontSize: 14, marginTop: 4 },
  scoreBadge: { backgroundColor: '#1f2937', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8 },
  scoreText: { color: '#34d399', fontWeight: '800', fontSize: 10 },
  playerMetaRow: { flexDirection: 'row', gap: 8, marginBottom: 18 },
  metaPill: { flex: 1, backgroundColor: '#162337', borderRadius: 14, paddingVertical: 10, paddingHorizontal: 10 },
  metaLabel: { color: '#94a3b8', fontSize: 10, textTransform: 'uppercase', marginBottom: 4 },
  metaValue: { color: '#f8fafc', fontWeight: '800', fontSize: 18 },
  timelineBlock: { marginBottom: 18 },
  timelineTrack: { height: 8, backgroundColor: '#1c2943', borderRadius: 999, overflow: 'hidden' },
  timelineProgress: { height: '100%', backgroundColor: '#8b5cf6', borderRadius: 999 },
  timelineLabels: { marginTop: 8, flexDirection: 'row', justifyContent: 'space-between' },
  timelineText: { color: '#94a3b8', fontSize: 12 },
  controlsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16, marginBottom: 12 },
  controlButton: { width: 52, height: 52, borderRadius: 18, backgroundColor: '#18263d', alignItems: 'center', justifyContent: 'center' },
  playButton: { width: 64, height: 64, borderRadius: 24, backgroundColor: '#f8fafc', alignItems: 'center', justifyContent: 'center' },
  demoNote: { color: '#94a3b8', fontSize: 11, marginBottom: 12, lineHeight: 16 },
  chordPanel: { backgroundColor: '#14213a', borderRadius: 20, borderWidth: 1, borderColor: '#26395f', padding: 16 },
  chordHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  chordLabel: { color: '#94a3b8', fontSize: 11, textTransform: 'uppercase', marginBottom: 8 },
  chordRow: { flexDirection: 'row', alignItems: 'baseline', gap: 14, flexWrap: 'wrap' },
  chordMain: { fontSize: 42, color: '#f8fafc', fontWeight: '800' },
  chordSmall: { fontSize: 20, color: '#cbd5e1', fontWeight: '700' },
  sidePanel: { flex: 1, gap: 0 },
  panel: { backgroundColor: '#101b2c', borderRadius: 24, borderWidth: 1, borderColor: '#243653', padding: 18, marginBottom: 16 },
  quickActionsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 },
  quickActionItem: { width: '47%', backgroundColor: '#172637', borderRadius: 16, paddingVertical: 12, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center', minHeight: 92 },
  quickActionActive: { borderWidth: 1, borderColor: '#8b5cf6' },
  quickActionIcon: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  quickActionLabel: { color: '#e2e8f0', fontWeight: '700', fontSize: 12, textAlign: 'center' },
  quickActionState: { color: '#a78bfa', fontSize: 11, marginTop: 4 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#101b2e', borderWidth: 1, borderColor: '#1d2a42', borderRadius: 16, paddingHorizontal: 14, minHeight: 48, marginTop: 14 },
  searchInput: { flex: 1, color: '#f8fafc', fontSize: 15 },
  genreList: { flexDirection: 'row', gap: 10, marginTop: 14, marginBottom: 8 },
  genreChip: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999, backgroundColor: '#172637' },
  genreChipActive: { backgroundColor: '#6d42d8' },
  genreChipText: { color: '#cbd5e1', fontWeight: '600' },
  genreChipTextActive: { color: '#fff', fontWeight: '700' },
  songList: { marginTop: 14, gap: 10 },
  songItem: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#162338', borderRadius: 14, paddingVertical: 8, paddingHorizontal: 10 },
  songItemActive: { backgroundColor: '#1d2d47', borderWidth: 1, borderColor: '#3b82f6' },
  songPick: { flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 42 },
  removeButton: { padding: 8 },
  songDot: { width: 10, height: 10, borderRadius: 999, marginRight: 10 },
  songSummary: { flex: 1 },
  songListTitle: { color: '#f8fafc', fontWeight: '700', marginBottom: 2 },
  songListMeta: { color: '#94a3b8', fontSize: 12 },
  emptyText: { color: '#94a3b8', paddingVertical: 18 },
  emptyState: { alignItems: 'center', paddingVertical: 30, gap: 10 },
  emptyTitle: { color: '#f8fafc', fontWeight: '800', fontSize: 19, marginTop: 8 },
  genreSection: { backgroundColor: '#101b2c', borderRadius: 24, borderWidth: 1, borderColor: '#243653', padding: 18, marginBottom: 16 },
  profileTitle: { color: '#f8fafc', fontWeight: '800', fontSize: 23, marginTop: 18 },
  profileText: { color: '#94a3b8', marginTop: 12, lineHeight: 20 },
  bottomNav: { position: 'absolute', bottom: 8, left: 16, right: 16, height: 74, backgroundColor: '#101b2c', borderRadius: 22, borderWidth: 1, borderColor: '#213453', flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center', paddingHorizontal: 12 },
  navItem: { alignItems: 'center', justifyContent: 'center', flex: 1 },
  navText: { color: '#94a3b8', fontSize: 11, marginTop: 3, fontWeight: '600' },
  navTextActive: { color: '#8b5cf6', fontSize: 11, marginTop: 3, fontWeight: '700' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'center', alignItems: 'center', padding: 20 },
  modalCard: { width: '100%', maxWidth: 380, backgroundColor: '#101b2c', borderColor: '#2a3654', borderWidth: 1, borderRadius: 24, padding: 22 },
  modalDescription: { color: '#94a3b8', marginTop: 8 },
  adjustRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginVertical: 24 },
  adjustButton: { width: 50, height: 50, borderRadius: 16, backgroundColor: '#1a2b44', alignItems: 'center', justifyContent: 'center' },
  adjustText: { color: '#fff', fontSize: 28, fontWeight: '700' },
  adjustValue: { color: '#fff', fontSize: 22, fontWeight: '800' },
  modalActions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  disabledButton: { opacity: 0.5 },
});
