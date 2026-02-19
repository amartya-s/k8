# k8

Kubernetes sandbox with three workloads:

- `chaos-controller`: Flask API that lists pods/deployments, scales deployments, and deletes pods via the Kubernetes Python client.
- `chaos-controller-frontend`: Nginx-served static UI that visualizes deployments/pods and calls the controller API.
- `demo-app`: Nginx sample workload used as a target for scale/terminate actions.

## Architecture
```text
Browser
  -> Service chaos-controller-frontend (LoadBalancer :80)
      -> Deployment chaos-controller-frontend (nginx)
          -> serves static UI
          -> proxies /chaos-controller/* to chaos-controller service

Service chaos-controller (ClusterIP :8081 -> pod :80)
  -> Deployment chaos-controller (Flask)
      -> Kubernetes API (pods, deployments, deployments/scale)

Service demo-app (LoadBalancer :80, NodePort :30001)
  -> Deployment demo-app (replicas=2)
```

## Build images

Kubernetes manifests reference:

- `chaos-controller-image`
- `demo-app-image`

Build both:

```bash
./build-docker.sh
```


## Important frontend mount requirement

`chaos-controller-frontend-deployment.yaml` mounts a `hostPath` at `/static-files` and then mounts:

- `/static-files` -> `/usr/share/nginx/html`
- `/static-files/default.conf` -> `/etc/nginx/conf.d/default.conf`

For Minikube, start with a mount so frontend assets from `chaos-controller/frontend/` are available in the node:

```bash
minikube start --driver=qemu --mount=true --mount-string=/Users/amartyasarkar/PycharmProjects/k8/chaos-controller/frontend/:/static-files
```

Without this mount, the frontend pod will not have the expected static files and Nginx config.

## Deploy

Apply manifests in this order:

```bash
kubectl apply -f chaos-controller-rbac.yaml
kubectl apply -f chaos-controller-deployment.yaml
kubectl apply -f chaos-controller-service.yaml
kubectl apply -f chaos-controller-frontend-deployment.yaml
kubectl apply -f chaos-controller-frontend-service.yaml
kubectl apply -f demo-app-deployment.yaml
kubectl apply -f demo-app-service.yaml
```


## Access

- Frontend UI: `chaos-controller-frontend` service on port `80` (LoadBalancer)
- API from UI: default base path is `/chaos-controller` (proxied by Nginx)
- Demo app: NodePort `30001`

Example with Minikube:

```bash
minikube service chaos-controller-frontend --url
minikube service demo-app --url
```

## API (chaos-controller)

Base URL inside frontend defaults to `/chaos-controller`.

- `GET /pods?namespace=<ns>`
- `GET /namespaces/<ns>/pods`
- `DELETE /namespaces/<ns>/pods/<name>`
- `GET /deployments?namespace=<ns>`
- `GET /namespaces/<ns>/deployments`
- `PATCH /namespaces/<ns>/deployments/<name>/scale`


## UI behavior

- Polls every 1 second for pods and deployments.
- Groups pods to deployments using deployment selector label matching.
- Supports:
  - deployment scale up/down (`+1` / `-1`)
  - pod terminate (delete)
- Shows container state chips using `container_statuses` (`running`, `waiting`, `terminated`, `unknown`) with runtime.
- Clicking a `demo-app` pod opens demo app URL (default `http://<host>:30001`, overridable with `?demoAppUrl=`).
- API base is configurable in UI and via `?apiBase=`.

![img.png](img.png)