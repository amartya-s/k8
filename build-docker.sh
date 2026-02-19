echo "docker build -t demo-app-image ."
cd demo-app;docker build -t demo-app-image .;
echo "docker build -t chaos-controller-image ."
cd chaos-controller;docker build -t chaos-controller-image .;