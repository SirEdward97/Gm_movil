import React, { useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import WebView from 'react-native-webview';

const GAME_URL =
  Platform.OS === 'android'
    ? 'file:///android_asset/game/index.html'
    : 'file:///android_asset/game/index.html';

function App(): React.JSX.Element {
  const webViewRef = useRef<WebView<{}>>(null);
  const [hasError, setHasError] = useState(false);

  return (
    <SafeAreaProvider>
      <View style={styles.container}>
        <StatusBar hidden animated />
        {hasError ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorTitle}>No se pudo cargar el juego 3D</Text>
            <Text style={styles.errorCopy}>
              Verifica que los assets del juego estén compilados correctamente.
            </Text>
            <Pressable
              onPress={() => {
                setHasError(false);
                webViewRef.current?.reload();
              }}
              style={styles.retryBtn}
            >
              <Text style={styles.retryText}>REINTENTAR</Text>
            </Pressable>
          </View>
        ) : (
          <WebView<{}>
            ref={webViewRef}
            source={{ uri: GAME_URL }}
            style={styles.webview}
            originWhitelist={['*']}
            javaScriptEnabled
            domStorageEnabled
            allowFileAccess
            allowUniversalAccessFromFileURLs
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            overScrollMode="never"
            bounces={false}
            scrollEnabled={false}
            setSupportMultipleWindows={false}
            onError={() => setHasError(true)}
          />
        )}
      </View>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#14161c',
  },
  webview: {
    flex: 1,
    backgroundColor: '#14161c',
  },
  errorBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 12,
  },
  errorTitle: {
    color: '#f7f4ef',
    fontSize: 20,
    fontWeight: '800',
  },
  errorCopy: {
    color: '#9aa0ad',
    fontSize: 14,
    textAlign: 'center',
  },
  retryBtn: {
    marginTop: 8,
    backgroundColor: '#e63946',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 10,
  },
  retryText: {
    color: '#ffffff',
    fontWeight: '800',
    letterSpacing: 1,
  },
});

export default App;
