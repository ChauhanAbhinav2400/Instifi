import { Link } from "../../router.tsx";

export default function NotFoundPage() {
  return (
    <div className="not-found">
      <h1>This page does not exist.</h1>
      <p className="muted">The route is not part of the InstiFi console.</p>
      <Link className="btn btn-primary btn-md" to="/">
        Back to overview
      </Link>
    </div>
  );
}