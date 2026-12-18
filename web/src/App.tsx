import { ConfigProvider, theme as antdTheme } from 'antd';
import React, { useEffect, useState } from 'react';
import { DeployPage } from './components/DeployPage';
import { MiniPage } from './components/MiniPage';
import { ThemeProvider, useTheme } from './theme';


// smartphone width -> compact view: swap the 3-column deploy tab for the /mini page
const useIsMobile = () => {
  const [mobile, setMobile] = useState(
    () => window.matchMedia('(max-width: 768px)').matches
  );
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 768px)');
    const onChange = () => setMobile(mq.matches);
    mq.addEventListener('change', onChange);
    // some webviews don't fire the mq 'change' event on viewport resize
    window.addEventListener('resize', onChange);
    return () => {
      mq.removeEventListener('change', onChange);
      window.removeEventListener('resize', onChange);
    };
  }, []);
  return mobile;
};

const ThemedApp: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isDark, colors } = useTheme();


  return (
    <ConfigProvider
      theme={{
        algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        token: {
          colorBgBase: colors.background,
          colorBgContainer: colors.surface,
          colorTextBase: colors.text,
          colorBorder: colors.border,
          colorPrimary: '#4d9fff',
        },
      }}
    >
      <div
        style={{
          height: '100vh',
          display: 'flex',
          flexDirection: 'column',
          background: colors.background,
          color: colors.text,
        }}
      >
        {children}
      </div>
    </ConfigProvider>
  );
};

export const App: React.FC = () => {
  const mobile = useIsMobile();
  return (
    <ThemeProvider>
      <ThemedApp>
        {mobile ? <MiniPage /> : <DeployPage />}
      </ThemedApp>
    </ThemeProvider>
  );
};




export const MiniApp: React.FC = () => {
  return (
    <ThemeProvider>
      <ThemedApp>
        <MiniPage />
      </ThemedApp>
    </ThemeProvider>
  );
};
