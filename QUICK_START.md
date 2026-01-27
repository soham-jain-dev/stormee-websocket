# 🚀 Stormee WebSocket Library - Quick Start Guide

## ✅ What's Been Created

All library files have been created in: `npmPackages/@stormee-websocket/`

```
@stormee-websocket/
├── package.json              ✅ Created
├── tsconfig.json            ✅ Created
├── rollup.config.js         ✅ Created
├── README.md                ✅ Created
├── LICENSE                  ✅ Created
├── .npmignore              ✅ Created
└── src/
    ├── core/               ✅ Core files copied
    │   ├── index.ts
    │   ├── StormeeService.ts
    │   ├── WebSocketManager.ts
    │   ├── MsgPackOpusProcessor.ts
    │   └── types.ts
    ├── react/              ✅ React wrapper created
    │   ├── index.ts
    │   └── useStormee.ts
    └── vscode/             ✅ VS Code adapter created
        ├── index.ts
        └── StormeeVSCodeAdapter.ts
```

## 📦 Build & Install Instructions

### Step 1: Install Dependencies

```bash
cd npmPackages/@stormee-websocket
npm install
```

### Step 2: Build the Library

```bash
npm run build
```

This will create:
- `dist/core/` - Framework-agnostic core
- `dist/react/` - React hooks
- `dist/vscode/` - VS Code adapter

### Step 3: Create Package

```bash
npm pack
```

This creates: `stormee-websocket-library-1.0.0.tgz`

### Step 4: Install in Main Project

```bash
cd ../..  # Go back to main project root
npm install ./npmPackages/@stormee-websocket/stormee-websocket-library-1.0.0.tgz
```

## 🔄 Update Your Codebase

### Before (Old Import):
```typescript
import { useStormee } from '@/widgets/audio-recorder/components/new-stormee-architecture/useStormee';
import { StormeeService } from '@/widgets/audio-recorder/components/new-stormee-architecture/StormeeService';
```

### After (New Import):
```typescript
import { useStormee } from '@stormee-websocket/library/react';
import { StormeeService } from '@stormee-websocket/library/core';
```

## 🎯 Usage Examples

### In Your React App (Current Project)

```typescript
import { useStormee } from '@stormee-websocket/library/react';

function VoiceComponent() {
  const stormee = useStormee({
    websocket: { url: 'ws://localhost:8000/ws' },
    audio: { sampleRate: 24000, autoPlay: true },
    sessionId: sessionId,
  });

  return (
    <button onClick={() => stormee.startStreaming({ /* ... */ })}>
      Start
    </button>
  );
}
```

### In VS Code Extension

```typescript
import { StormeeService } from '@stormee-websocket/library/core';
import { StormeeVSCodeAdapter } from '@stormee-websocket/library/vscode';

// Use core service directly (no React)
const service = new StormeeService({
  websocket: { url: 'ws://localhost:8000/ws' },
  audio: { sampleRate: 24000 },
  eventHandlers: {
    onTranscription: (text) => console.log(text),
  },
});

await service.initialize();
await service.connect('session-id');
```

## 🛠️ Development Workflow

### Make Changes to Library

1. Edit files in `npmPackages/@stormee-websocket/src/`
2. Rebuild: `npm run build`
3. Pack: `npm pack`
4. Reinstall in main project: `npm install ./npmPackages/@stormee-websocket/stormee-websocket-library-1.0.0.tgz`

### Watch Mode (Auto-rebuild)

```bash
cd npmPackages/@stormee-websocket
npm run watch
```

## 📝 Files to Update in Main Project

Find and replace imports in:
- `src/widgets/audio-recorder/hooks/useStormeeWebSocket.tsx`
- `src/widgets/audio-recorder/hooks/useConversationManager.tsx`
- Any other files importing from `new-stormee-architecture/`

Search command:
```bash
grep -r "new-stormee-architecture" src/
```

## ✨ Key Benefits

✅ **Reusable** - Use in React app AND VS Code extension  
✅ **Framework-agnostic core** - Works everywhere  
✅ **Type-safe** - Full TypeScript support  
✅ **Tree-shakeable** - Import only what you need  
✅ **Versioned** - Easy updates and rollbacks  

## 🚨 Common Issues

### Issue: Module not found after install

**Solution:** Make sure to use the correct import path:
```typescript
// ❌ Wrong
import { useStormee } from '@stormee-websocket';

// ✅ Correct
import { useStormee } from '@stormee-websocket/library/react';
```

### Issue: Build errors

**Solution:** Check that all dependencies are installed:
```bash
cd npmPackages/@stormee-websocket
npm install
```

## 📚 Next Steps

1. ✅ Run the build commands above
2. ✅ Install the library in your main project
3. ✅ Update imports in your codebase
4. ✅ Test in React app
5. ✅ Use in VS Code extension

---

**Need help?** Check the README.md in the library folder for detailed API documentation.
