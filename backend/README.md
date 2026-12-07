# Homero Audio Backend

Backend Python separado para receber arquivos de áudio. Esta etapa valida e recebe o arquivo; ainda não executa detecção de acordes.

## Executar localmente

```bash
cd backend
python -m pip install -r requirements.txt
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Documentação interativa: `http://localhost:8000/docs`.

## Endpoints

- `GET /health`: verifica se o serviço está ativo.
- `POST /analyze`: recebe áudio nos formatos MP3, WAV, M4A, AAC, OGG ou FLAC, até 50 MB.

## Executar com Docker

Na raiz do repositório, rode `docker compose up --build`.

A próxima etapa será conectar o motor de detecção de acordes e retornar uma linha do tempo.
