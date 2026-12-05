import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LessonsLearnedScreen } from './LessonsLearnedScreen';
import '../../shared-ui/src/theme.css';
import '../../shared-ui/src/CollectionSurface.css';
import '../../shared-ui/src/controls.css';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <LessonsLearnedScreen />
    </QueryClientProvider>
  </React.StrictMode>,
);
