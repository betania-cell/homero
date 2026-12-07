import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Constants from 'expo-constants';
import * as DocumentPicker from 'expo-document-picker';
import { MaterialCommunityIcons } from '@expo/vector-icons';

type Song = { title: string; artist: string; style: string; key: string; bpm: number; accent: string };
type UploadResponse = { job_id: string; status: string; filename: string; size_bytes: number; message: string };

const songs: Song[] = [
  { title: 'Cafeína e Sol', artist: 'Luna Harp', style: 'MPB', key: 'D', bpm: 82, accent: '#8b5cf6' },
  { title: 'Vento Fora', artist: 'Silveira', style: 'Pop', key: 'G', bpm: 90, accent: '#22c55e' },
  { title: 'Entre Pontos', artist: 'AsterN', style: 'Indie', key: 'A', bpm: 76, accent: '#f59e0b' },
  { title: 'Madrugada Azul', artist: 'Pilar Vale', style: 'Folk', key: 'E', bpm: 68, accent: '#38bdf8' },
];

const apiUrl = String(Constants.expoConfig?.extra?.audioApiUrl ?? 'http://localhost:8000').replace(/\/$/, '');

export default function App() {
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [uploadedFile, setUploadedFile] = useState<UploadResponse | null>(null);

  const filteredSongs = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? songs.filter((song) => `${song.title} ${song.artist} ${song.style} ${song.key}`.toLowerCase().includes(term)) : songs;
  }, [query]);

  const chooseAndUploadAudio = async () => {
    setStatus('');
    setUploadedFile(null);
    try {
      const selection = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true, multiple: false });
      if (selection.canceled) return;
      const asset = selection.assets[0];
      if (!asset) {
        setStatus('Não foi possível acessar o arquivo selecionado.');
        return;
      }

      setBusy(true);
      setStatus('Enviando áudio…');
      const form = new FormData();
      if (Platform.OS === 'web' && asset.file) {
        form.append('file', asset.file, asset.name);
      } else {
        form.append('file', {
          uri: asset.uri,
          name: asset.name,
          type: asset.mimeType ?? 'application/octet-stream',
        } as unknown as Blob);
      }

      const response = await fetch(`${apiUrl}/analyze`, { method: 'POST', body: form });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const detail = typeof payload?.detail === 'string' ? payload.detail : `Falha no envio (${response.status}).`;
        throw new Error(detail);
      }
      setUploadedFile(payload as UploadResponse);
      setStatus(payload?.message ?? 'Áudio recebido pelo servidor.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message || 'Não foi possível enviar o áudio.' : 'Não foi possível enviar o áudio.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.shell}>
          <View style={styles.topBar}>
            <View style={styles.logo}><Text style={styles.logoText}>H</Text></View>
            <Text style={styles.brand}>HOMERO</Text>
            <Text style={styles.apiLabel}>ÁUDIO NO SERVIDOR</Text>
          </View>

          <View style={styles.heroCard}>
            <Text style={styles.kicker}>Seu estúdio musical</Text>
            <Text style={styles.heroTitle}>Envie uma música para análise</Text>
            <Text style={styles.bodyText}>Selecione um arquivo de áudio. O backend valida e recebe o arquivo; a detecção de acordes será adicionada numa próxima etapa.</Text>
            <TouchableOpacity style={[styles.primaryButton, busy && styles.disabled]} onPress={chooseAndUploadAudio} disabled={busy} accessibilityRole="button">
              {busy ? <ActivityIndicator color="#fff" /> : <MaterialCommunityIcons name="upload" size={20} color="#fff" />}
              <Text style={styles.primaryButtonText}>{busy ? 'Enviando…' : 'Selecionar áudio'}</Text>
            </TouchableOpacity>
            <Text style={styles.hint}>MP3, WAV, M4A, AAC, OGG ou FLAC · até 50 MB</Text>
            {!!status && <Text accessibilityLiveRegion="polite" style={[styles.status, uploadedFile ? styles.success : null]}>{status}</Text>}
            {uploadedFile && <Text style={styles.jobId}>ID do envio: {uploadedFile.job_id}</Text>}
          </View>

          <View style={styles.libraryCard}>
            <Text style={styles.sectionTitle}>Biblioteca</Text>
            <View style={styles.searchRow}>
              <MaterialCommunityIcons name="magnify" size={20} color="#9ca3af" />
              <TextInput value={query} onChangeText={setQuery} placeholder="Buscar música, artista ou tom" placeholderTextColor="#94a3b8" style={styles.searchInput} />
            </View>
            {filteredSongs.map((song) => (
              <View key={song.title} style={styles.songRow}>
                <View style={[styles.songDot, { backgroundColor: song.accent }]} />
                <View style={styles.songInfo}>
                  <Text style={styles.songTitle}>{song.title}</Text>
                  <Text style={styles.songMeta}>{song.artist} · {song.style}</Text>
                </View>
                <Text style={styles.songKey}>{song.key} · {song.bpm} BPM</Text>
              </View>
            ))}
            {filteredSongs.length === 0 && <Text style={styles.bodyText}>Nenhuma música encontrada.</Text>}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#08111c' },
  container: { flexGrow: 1, paddingBottom: 32 },
  shell: { width: '100%', maxWidth: 960, alignSelf: 'center', padding: 20 },
  topBar: { flexDirection: 'row', alignItems: 'center', marginBottom: 24 },
  logo: { width: 42, height: 42, borderRadius: 14, backgroundColor: '#8b5cf6', alignItems: 'center', justifyContent: 'center' },
  logoText: { color: '#fff', fontSize: 22, fontWeight: '700' },
  brand: { flex: 1, marginLeft: 12, color: '#f8fafc', fontSize: 18, fontWeight: '700', letterSpacing: 1.2 },
  apiLabel: { color: '#94a3b8', fontSize: 11, fontWeight: '700', letterSpacing: 1 },
  heroCard: { backgroundColor: '#111c2d', borderColor: '#24324f', borderWidth: 1, borderRadius: 22, padding: 24, marginBottom: 18 },
  kicker: { color: '#a78bfa', fontSize: 12, fontWeight: '700', letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 8 },
  heroTitle: { color: '#f8fafc', fontSize: 28, fontWeight: '800', marginBottom: 10 },
  bodyText: { color: '#cbd5e1', fontSize: 14, lineHeight: 21, marginBottom: 16 },
  primaryButton: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, backgroundColor: '#7c3aed', paddingHorizontal: 18, paddingVertical: 13, borderRadius: 14, minWidth: 180 },
  disabled: { opacity: 0.65 },
  primaryButtonText: { color: '#fff', fontWeight: '700' },
  hint: { color: '#94a3b8', fontSize: 12, marginTop: 12 },
  status: { color: '#fbbf24', fontSize: 13, marginTop: 14 },
  success: { color: '#34d399' },
  jobId: { color: '#94a3b8', fontSize: 12, marginTop: 6 },
  libraryCard: { backgroundColor: '#101b2c', borderRadius: 22, borderWidth: 1, borderColor: '#243653', padding: 20 },
  sectionTitle: { color: '#f8fafc', fontWeight: '700', fontSize: 17, marginBottom: 14 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#0b1524', borderWidth: 1, borderColor: '#1d2a42', borderRadius: 14, paddingHorizontal: 12, marginBottom: 12 },
  searchInput: { flex: 1, color: '#f8fafc', minHeight: 44 },
  songRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, borderTopWidth: 1, borderTopColor: '#1e2d46' },
  songDot: { width: 10, height: 10, borderRadius: 10, marginRight: 12 },
  songInfo: { flex: 1 },
  songTitle: { color: '#f8fafc', fontWeight: '700' },
  songMeta: { color: '#94a3b8', fontSize: 12, marginTop: 3 },
  songKey: { color: '#cbd5e1', fontSize: 12, fontWeight: '600' },
});
