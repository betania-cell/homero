# Homero Audio Backend

Backend Python separado para receber e analisar arquivos de áudio.

## Executar

```bash
cd backend
python -m pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Documentação: `http://localhost:8000/docs`

## Endpoints atuais

- `GET /health`: verifica se o serviço está ativo.
- `POST /analyze`: recebe um arquivo de áudio e valida seu formato e tamanho.

## Próxima etapa

Conectar o motor real de detecção de acordes e retornar uma linha do tempo.
