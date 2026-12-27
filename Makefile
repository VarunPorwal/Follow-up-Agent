.PHONY: help up down logs doctor seed reset demo-reply test eval crash

help:            ## Show this list
	@grep -E '^[a-z-]+:.*##' Makefile | sed 's/:.*##/\t/' | expand -t 14

up: .env         ## Build and start everything, then open http://localhost:3000
	docker compose up --build -d --wait
	@echo "Open http://localhost:3000"

.env:
	cp .env.example .env

down:            ## Stop everything. Data is kept
	docker compose down

logs:            ## Follow the backend log
	docker compose logs -f backend

doctor:          ## Check the database, Gemini and Gmail settings. Sends no email
	docker compose run --rm backend python -m app.doctor

seed:            ## Load the 43 invoices if the database is empty
	docker compose exec backend python -m app.seed

reset:           ## Delete everything and load the 43 invoices again
	docker compose exec backend python -m app.seed --reset

demo-reply:      ## Send one of the 41 sample replies: make demo-reply N=8
	docker compose exec backend python -m app.mail.simulate $(N)

crash:           ## Kill the backend without warning, then start it again
	docker compose kill -s KILL backend
	docker compose up -d --wait

test:            ## Run the tests. No keys needed
	docker compose run --rm backend pytest -q

eval:            ## Measure the AI on every data set, and write backend/evals/report.md
	docker compose run --rm backend python -m evals.run
