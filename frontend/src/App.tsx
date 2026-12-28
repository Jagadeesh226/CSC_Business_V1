import { createBrowserRouter, RouterProvider } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AppRoutes } from './routes'
import { Snow } from './components/Snow'

const queryClient = new QueryClient({
  defaultOptions: {
    // "always": without internet a request fails at once with a message. By default it would
    // wait, unseen, for the connection to return: a page loading forever.
    queries: { retry: false, refetchOnWindowFocus: false, networkMode: 'always' },
    mutations: { networkMode: 'always' },
  },
})

// A data router is needed so pages can warn before leaving with unsaved input.
const router = createBrowserRouter([{ path: '*', element: <AppRoutes /> }])

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Snow />
    </QueryClientProvider>
  )
}

export default App
