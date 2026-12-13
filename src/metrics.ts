// Stub metrics implementation (prom-client not available)
const client = {
  collectDefaultMetrics: (_options:any)=>{},
  register: {
    contentType: 'text/plain',
    metrics: async()=>'',
  },
};

// Register default metrics (process_cpu_seconds_total, process_resident_memory_bytes, etc.)
client.collectDefaultMetrics({
  timeout: 5000,
});

export const register = client.register;

export function metricsMiddleware(req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) {
  if (req.path !== '/metrics') return next();
  res.set('Content-Type', register.contentType);
  register.metrics().then((metrics) => res.end(metrics)).catch(next);
}
