import os
from flask import Flask, jsonify, request
from kubernetes import client, config
from kubernetes.client.rest import ApiException
from kubernetes.config.config_exception import ConfigException
import logging

app = Flask(__name__)


def load_kube_config():
    try:
        config.load_incluster_config()
    except ConfigException:
        config.load_kube_config()


def resolve_namespace(path_namespace=None):
    if path_namespace:
        return path_namespace
    return request.args.get("namespace") or "default"


def container_status_to_dict(status):
    state = "unknown"
    reason = None

    started_at = None
    finished_at = None

    if status.state:
        if status.state.running:
            state = "running"
            reason = "Running"
            started_at = status.state.running.started_at
        elif status.state.waiting:
            state = "waiting"
            reason = status.state.waiting.reason or "Waiting"
        elif status.state.terminated:
            state = "terminated"
            reason = status.state.terminated.reason or f"ExitCode:{status.state.terminated.exit_code}"
            started_at = status.state.terminated.started_at
            finished_at = status.state.terminated.finished_at

    return {
        "name": status.name,
        "ready": bool(status.ready),
        "restart_count": status.restart_count or 0,
        "state": state,
        "reason": reason,
        "started_at": started_at.isoformat() if started_at else None,
        "finished_at": finished_at.isoformat() if finished_at else None,
    }


def pod_to_dict(pod):
    return {
        "name": pod.metadata.name,
        "namespace": pod.metadata.namespace,
        "phase": pod.status.phase,
        "start_time": pod.status.start_time.isoformat() if pod.status.start_time else None,
        "node": pod.spec.node_name,
        "labels": pod.metadata.labels or {},
        "container_statuses": [container_status_to_dict(cs) for cs in (pod.status.container_statuses or [])],
    }


def deployment_to_dict(deployment):
    status = deployment.status
    spec = deployment.spec
    return {
        "name": deployment.metadata.name,
        "namespace": deployment.metadata.namespace,
        "desired_replicas": spec.replicas or 0,
        "ready_replicas": status.ready_replicas or 0,
        "available_replicas": status.available_replicas or 0,
        "updated_replicas": status.updated_replicas or 0,
        "selector": (spec.selector.match_labels or {}) if spec.selector else {},
    }


@app.get("/pods")
@app.get("/namespaces/<namespace>/pods")
def list_pods(namespace=None):
    load_kube_config()
    v1 = client.CoreV1Api()
    ns = resolve_namespace(namespace)
    pod_list = v1.list_namespaced_pod(namespace=ns, watch=False)
    logging.debug(f"Pod list: {pod_list}")
    return jsonify([pod_to_dict(pod) for pod in pod_list.items])


@app.post("/namespaces/<namespace>/pods")
def create_pod(namespace):
    load_kube_config()
    v1 = client.CoreV1Api()
    body = request.get_json(silent=True)
    if not body:
        return jsonify({"error": "pod manifest required"}), 400
    try:
        pod = v1.create_namespaced_pod(namespace=namespace, body=body)
    except ApiException as exc:
        return jsonify({"error": exc.reason, "status": exc.status, "body": exc.body}), exc.status
    return jsonify(pod_to_dict(pod)), 201


@app.get("/namespaces/<namespace>/pods/<name>")
def get_pod(namespace, name):
    load_kube_config()
    v1 = client.CoreV1Api()
    try:
        pod = v1.read_namespaced_pod(name=name, namespace=namespace)
    except ApiException as exc:
        return jsonify({"error": exc.reason, "status": exc.status, "body": exc.body}), exc.status
    return jsonify(pod_to_dict(pod))


@app.get("/deployments")
@app.get("/namespaces/<namespace>/deployments")
def list_deployments(namespace=None):
    load_kube_config()
    apps_v1 = client.AppsV1Api()
    ns = resolve_namespace(namespace)
    deployments = apps_v1.list_namespaced_deployment(namespace=ns, watch=False)
    return jsonify([deployment_to_dict(item) for item in deployments.items])


@app.patch("/namespaces/<namespace>/deployments/<name>/scale")
def scale_deployment(namespace, name):
    load_kube_config()
    apps_v1 = client.AppsV1Api()
    body = request.get_json(silent=True) or {}
    delta = body.get("delta", 1)
    try:
        delta = int(delta)
    except (TypeError, ValueError):
        return jsonify({"error": "delta must be an integer"}), 400
    if delta == 0:
        return jsonify({"error": "delta must not be zero"}), 400

    try:
        scale = apps_v1.read_namespaced_deployment_scale(name=name, namespace=namespace)
        current_replicas = scale.spec.replicas or 0
        target_replicas = max(current_replicas + delta, 0)
        apps_v1.patch_namespaced_deployment_scale(
            name=name,
            namespace=namespace,
            body={"spec": {"replicas": target_replicas}},
        )
        deployment = apps_v1.read_namespaced_deployment(name=name, namespace=namespace)
    except ApiException as exc:
        return jsonify({"error": exc.reason, "status": exc.status, "body": exc.body}), exc.status

    return jsonify(deployment_to_dict(deployment))


@app.post("/namespaces/<namespace>/pods/<name>/restart")
def restart_pod(namespace, name):
    load_kube_config()
    v1 = client.CoreV1Api()
    try:
        result = v1.delete_namespaced_pod(name=name, namespace=namespace)
    except ApiException as exc:
        return jsonify({"error": exc.reason, "status": exc.status, "body": exc.body}), exc.status
    return jsonify(
        {
            "name": name,
            "namespace": namespace,
            "action": "restart",
            "status": result.status.to_dict(),
            "details": result.to_dict(),
        }
    )


@app.delete("/namespaces/<namespace>/pods/<name>")
def delete_pod(namespace, name):
    load_kube_config()
    v1 = client.CoreV1Api()
    try:
        result = v1.delete_namespaced_pod(name=name, namespace=namespace)
    except ApiException as exc:
        return jsonify({"error": exc.reason, "status": exc.status, "body": exc.body}), exc.status
    return jsonify(
        {
            "name": name,
            "namespace": namespace,
            "status": result.status.to_dict(),
            "details": result.to_dict(),
        }
    )


@app.patch("/namespaces/<namespace>/pods/<name>")
def patch_pod(namespace, name):
    load_kube_config()
    v1 = client.CoreV1Api()
    body = request.get_json(silent=True)
    if not body:
        return jsonify({"error": "patch body required"}), 400
    try:
        pod = v1.patch_namespaced_pod(name=name, namespace=namespace, body=body)
    except ApiException as exc:
        return jsonify({"error": exc.reason, "status": exc.status, "body": exc.body}), exc.status
    return jsonify(pod_to_dict(pod))


@app.put("/namespaces/<namespace>/pods/<name>")
def replace_pod(namespace, name):
    load_kube_config()
    v1 = client.CoreV1Api()
    body = request.get_json(silent=True)
    if not body:
        return jsonify({"error": "pod manifest required"}), 400
    try:
        pod = v1.replace_namespaced_pod(name=name, namespace=namespace, body=body)
    except ApiException as exc:
        return jsonify({"error": exc.reason, "status": exc.status, "body": exc.body}), exc.status
    return jsonify(pod_to_dict(pod))
